/**
 * The client secrets of single sign-on providers, which are moving from plain text to encrypted.
 *
 * It takes two releases, because the previous version keeps running during an upgrade and only
 * knows the plain column. This release writes both columns and reads the encrypted one. The next
 * can stop using `client_secret` and blank it.
 */
import { eq } from 'drizzle-orm'
import { db } from './db/client.ts'
import { oidcProviders } from './db/schema.ts'
import { SecretError, decryptSecret, encryptSecret, secretKeys, usesCurrentKey } from './secrets.ts'

type StoredClientSecret = Pick<typeof oidcProviders.$inferSelect, 'id' | 'clientSecret' | 'clientSecretEncrypted'>

const location = (id: string) => ({ table: 'oidc_providers', column: 'client_secret_encrypted', id })

/** Both columns for a client secret. Without a key the encrypted one is cleared, so it is never out of date. */
export const clientSecretColumns = (id: string, clientSecret: string) => ({
  clientSecret,
  clientSecretEncrypted: secretKeys() ? encryptSecret(clientSecret, location(id)) : null,
})

/** A provider's client secret, ready to use. */
export function readClientSecret({ id, clientSecret, clientSecretEncrypted }: StoredClientSecret): string {
  if (!clientSecretEncrypted || !secretKeys()) return clientSecret
  try {
    return decryptSecret(clientSecretEncrypted, location(id))
  } catch (error) {
    if (!(error instanceof SecretError)) throw error
    // For example, another API instance has already moved to a new key. Sign-in should still work.
    console.error(`Client secret of single sign-on provider ${id}: ${error.message} Using the unencrypted copy.`)
    return clientSecret
  }
}

function isUpToDate({ id, clientSecret, clientSecretEncrypted }: StoredClientSecret) {
  if (!clientSecretEncrypted || !usesCurrentKey(clientSecretEncrypted)) return false
  try {
    return decryptSecret(clientSecretEncrypted, location(id)) === clientSecret
  } catch {
    return false
  }
}

/**
 * Run when the API starts: encrypts client secrets that are not encrypted yet, or not with the
 * current key. The plain column wins where the two differ, since every version writes it.
 * Returns how many were changed. Does nothing without a key.
 */
export async function encryptStoredClientSecrets(): Promise<number> {
  if (!secretKeys()) return 0
  return db.transaction(async (tx) => {
    // Locked, so a secret changed through another API instance meanwhile is not overwritten.
    const providers = await tx
      .select({
        id: oidcProviders.id,
        clientSecret: oidcProviders.clientSecret,
        clientSecretEncrypted: oidcProviders.clientSecretEncrypted,
      })
      .from(oidcProviders)
      .orderBy(oidcProviders.id)
      .for('update')
    const outdated = providers.filter((provider) => !isUpToDate(provider))
    for (const { id, clientSecret } of outdated) {
      await tx.update(oidcProviders).set(clientSecretColumns(id, clientSecret)).where(eq(oidcProviders.id, id))
    }
    return outdated.length
  })
}
