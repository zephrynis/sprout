/** Whether a form on the page, such as a comment, has something in it that was not sent, which leaving would lose. */
export const hasDraft = () =>
  document.querySelector('main form:not([data-changed="false"]) :is(textarea:not(:placeholder-shown), [type="submit"]:enabled)') !== null
