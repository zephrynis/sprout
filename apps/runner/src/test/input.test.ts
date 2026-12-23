import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchInputSchema, parse } from '../input.ts'

test('accepts the addresses that code hosts use, and hands them on unchanged', () => {
  for (const url of [
    'https://github.com/acme/app.git',
    'https://GitLab.example.com/group/sub-group/my_app',
    'https://code.example:8443/git/~ada/c++.git/',
    'https://192.0.2.1/acme/app.git',
    'https://[2001:db8::1]:8443/acme/app.git',
  ]) {
    const input = { repository: 'acme/app', url, branches: [{ name: 'main', commit: 'a'.repeat(40) }], token: 'x' }
    assert.equal(parse(fetchInputSchema, input).url, url)
  }
})
