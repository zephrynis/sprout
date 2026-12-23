/** The diff viewer and its highlighter are large, so they are their own download. Apart from the page, so that it can start before the page's code is there. */
export const loadDiffTab = () => import('./diff/diff-tab')
