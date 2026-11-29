// Per-route <title>, description, canonical and robots for the single-page
// app. worker.js sets the same values in the initial HTML for crawlers that
// do not run JavaScript; this keeps them correct after client-side navigation.
import { useEffect } from 'react'

const ORIGIN = 'https://melyqra.melyqratech.site'
const DEFAULT_TITLE = 'Melyqra Pay | M-Pesa Payment Gateway for Kenya'

function setMeta(selector: string, attribute: 'content' | 'href', value: string | null, create: () => HTMLElement) {
  let element = document.head.querySelector<HTMLElement>(selector)
  if (value === null) { element?.remove(); return }
  if (!element) { element = create(); document.head.appendChild(element) }
  element.setAttribute(attribute, value)
}

export function usePageMeta({ title, description, path, index = true }: { title: string; description?: string; path?: string; index?: boolean }) {
  useEffect(() => {
    const previousTitle = document.title
    document.title = title === DEFAULT_TITLE ? title : `${title} | Melyqra Pay`
    if (description) setMeta('meta[name="description"]', 'content', description, () => Object.assign(document.createElement('meta'), { name: 'description' }))
    setMeta('link[rel="canonical"]', 'href', index && path ? `${ORIGIN}${path}` : null, () => Object.assign(document.createElement('link'), { rel: 'canonical' }))
    setMeta('meta[name="robots"]', 'content', index ? 'index, follow' : 'noindex, nofollow', () => Object.assign(document.createElement('meta'), { name: 'robots' }))
    return () => { document.title = previousTitle }
  }, [title, description, path, index])
}
