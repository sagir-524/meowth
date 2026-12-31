/**
 * The Content-Security-Policy of the app: nothing from another site, and no
 * script or style element without the nonce of its answer. See "Architecture"
 * in docs/guide for what a new script or outside source needs.
 *
 * Only NODE_ENV=development allows more: Vite's HMR socket on another port, and
 * what the error page needs. Inertia shows that page in a frame that takes over
 * this policy, where its nonce does not match, so styles need no nonce there.
 * Script elements always do, to fail early.
 */
export function cspDirectives(development: boolean) {
  return {
    defaultSrc: [`'self'`],
    scriptSrc: [`'self'`, '@nonce'],
    // The error page of development has "onclick" in it
    scriptSrcAttr: [development ? `'unsafe-inline'` : `'none'`],
    // A nonce would make the browser ignore 'unsafe-inline'
    styleSrc: [`'self'`, development ? `'unsafe-inline'` : '@nonce'],
    // No style="" in HTML: Vue, the charts and the popups set styles from script,
    // which the policy does not stop
    styleSrcAttr: [development ? `'unsafe-inline'` : `'none'`],
    // blob: previews of chosen files. data: small files that Vite writes inline
    imgSrc: [`'self'`, 'data:', 'blob:'],
    connectSrc: development ? [`'self'`, 'ws:'] : [`'self'`],
    objectSrc: [`'none'`],
    baseUri: [`'none'`],
    formAction: [`'self'`],
    frameAncestors: [`'none'`],
  }
}
