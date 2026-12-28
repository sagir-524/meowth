/**
 * The nonce of the page's Content-Security-Policy. It stays that of the first
 * load: Inertia visits do not load a new document, so the browser goes on
 * checking against the first policy.
 */
export const nonce = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce

// The charts' styles (Unovis) read it from here
Object.assign(globalThis, { UNOVIS_NONCE: nonce })
