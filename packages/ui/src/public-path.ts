declare const __DELTAFORCE_SITE_BASE__: string | undefined

/** Deployment prefix is applied at the browser boundary, never stored in a map or plan. */
export const siteBase = typeof __DELTAFORCE_SITE_BASE__ === 'string' ? __DELTAFORCE_SITE_BASE__ : '/'

export function publicPath(url: string): string {
  if (siteBase === '/' || !url.startsWith('/') || url.startsWith('//') || url.startsWith(siteBase)) return url
  return siteBase + url.slice(1)
}
