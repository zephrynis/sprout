/** Descriptions that could not be saved before their page was left, until they are: the text and what it was meant to replace. */
export const unsavedTexts = new Map<string, { text: string; replaces: string }>()

/** Files on their way, also those of a page that was left. */
export const uploading = new Set<string>()

/** Whether something that was written, such as a comment or a description, is not sent or saved yet. */
export const hasUnsavedText = () => document.querySelector('main form[data-changed="true"]') !== null

/** The same for any form on the page that has something in it which leaving would lose. */
export const hasDraft = () =>
  hasUnsavedText() || document.querySelector('main form:not([data-changed]) :is(textarea:not(:placeholder-shown), [type="submit"]:enabled)') !== null
