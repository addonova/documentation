// Generate LLM-friendly documentation files (https://llmstxt.org/) from the
// rendered docs pages.
//
//   llms.txt       - a compact Markdown index grouped by section, with links
//                    and one-line descriptions, for LLMs to discover the docs.
//   llms-full.txt  - every page's Markdown concatenated into a single file,
//                    with relative ".md" links rewritten to absolute site URLs.
//
// Both are written into dist/ at build time; the docs source remains the single
// source of truth.

import { resolveDocPath } from './routes.mjs'

const SECTION_ORDER = [
  'docs',
  'guide',
  'reference',
  'api',
  'recipes',
  'resources',
  'blog',
  'release-notes',
  'versions',
]

function sectionTitle(segment) {
  const known = {
    docs: 'Documentation',
    guide: 'Guide',
    reference: 'Reference',
    api: 'API',
    recipes: 'Recipes',
    resources: 'Resources',
    blog: 'Blog',
    'release-notes': 'Release notes',
    versions: 'Versions',
  }
  if (known[segment]) return known[segment]
  const words = segment.replace(/[-_]/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function sectionOf(route) {
  const first = route.split('/').filter(Boolean)[0]
  return first || 'docs'
}

// README/index pages first, then alphabetical — mirrors the sidebar ordering.
function sortFiles(files) {
  return files.sort((a, b) => {
    const aIndex = a.endsWith('README.md') ? 0 : 1
    const bIndex = b.endsWith('README.md') ? 0 : 1
    if (aIndex !== bIndex) return aIndex - bIndex
    return a.localeCompare(b)
  })
}

// Assign an order derived from site.config.mjs nav so llms.txt follows the same
// reading order as the sidebar. Pages not named in nav fall in afterwards.
function buildPriority(siteConfig, pages) {
  const priority = new Map()
  let next = 0
  const assign = (route) => {
    if (!priority.has(route)) priority.set(route, next++)
  }
  for (const group of siteConfig.nav || []) {
    if (group.links) {
      for (const link of group.links) assign(link.href)
    }
    if (group.autodir) {
      const prefix = group.autodir + '/'
      const files = sortFiles(pages.map((p) => p.file).filter((f) => f.startsWith(prefix)))
      for (const file of files) {
        const page = pages.find((p) => p.file === file)
        if (page) assign(page.route)
      }
    }
  }
  return priority
}

function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim()
}

function isSectionIndex(route) {
  return route.split('/').filter(Boolean).length === 1
}

function sectionRank(segment) {
  const index = SECTION_ORDER.indexOf(segment)
  return index === -1 ? SECTION_ORDER.length : index
}

// Section order, then the section index page, then nav order, then route.
function comparePages(a, b, priority, bySection) {
  if (bySection) {
    const rank = sectionRank(sectionOf(a.route)) - sectionRank(sectionOf(b.route))
    if (rank) return rank
    if (sectionOf(a.route) !== sectionOf(b.route)) {
      return sectionOf(a.route).localeCompare(sectionOf(b.route))
    }
  }
  const ai = isSectionIndex(a.route) ? 0 : 1
  const bi = isSectionIndex(b.route) ? 0 : 1
  if (ai !== bi) return ai - bi
  const ap = priority.has(a.route) ? priority.get(a.route) : Number.MAX_SAFE_INTEGER
  const bp = priority.has(b.route) ? priority.get(b.route) : Number.MAX_SAFE_INTEGER
  return ap - bp || a.route.localeCompare(b.route)
}

export function buildLlmsTxt({ siteConfig, pages }) {
  const site = siteConfig.site
  const priority = buildPriority(siteConfig, pages)

  const bySection = new Map()
  for (const page of pages) {
    const section = sectionOf(page.route)
    if (!bySection.has(section)) bySection.set(section, [])
    bySection.get(section).push(page)
  }

  const sections = [...bySection.keys()].sort(
    (a, b) => sectionRank(a) - sectionRank(b) || a.localeCompare(b),
  )

  const lines = [`# ${site.name}`, '']
  lines.push(`> ${oneLine(site.description)}`, '')
  lines.push(`The full text of every page is available at [llms-full.txt](${site.url}/llms-full.txt).`, '')

  for (const section of sections) {
    const list = bySection.get(section)
    list.sort((a, b) => comparePages(a, b, priority, false))

    lines.push(`## ${sectionTitle(section)}`, '')
    for (const page of list) {
      const title = oneLine(page.title) || page.rel
      const url = `${site.url}${page.route}`
      const description = oneLine(page.description)
      lines.push(description ? `- [${title}](${url}): ${description}` : `- [${title}](${url})`)
    }
    lines.push('')
  }

  const optional = []
  if (site.github) optional.push(`- [GitHub repository](${site.github})`)
  if (site.npm) optional.push(`- [npm package](${site.npm})`)
  if (optional.length) {
    lines.push('## Optional', '', ...optional, '')
  }

  return lines.join('\n').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

// Rewrite relative ".md" links to absolute site URLs so the concatenated file
// stays navigable on its own.
function absolutizeLinks(markdown, page, routeMap, siteUrl) {
  return markdown.replace(/(\]\()([^)\s]+)(\))/g, (match, open, href, close) => {
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(href)) return match
    if (href.startsWith('#')) return match
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return match

    const hashIndex = href.indexOf('#')
    const target = hashIndex === -1 ? href : href.slice(0, hashIndex)
    const hash = hashIndex === -1 ? '' : href.slice(hashIndex)
    if (!target || !target.endsWith('.md')) return match

    const resolved = resolveDocPath(page.file, target)
    if (!resolved) return match
    const route = routeMap.get(resolved)
    if (!route) return match
    return `${open}${siteUrl}${route}${hash}${close}`
  })
}

// Drop a leading H1 so the generated per-page header is the only title.
function stripLeadingH1(markdown) {
  return markdown.replace(/^\s*#\s+.*\r?\n/, '')
}

export function buildLlmsFullTxt({ siteConfig, pages, routeMap }) {
  const site = siteConfig.site
  const priority = buildPriority(siteConfig, pages)

  const ordered = [...pages].sort((a, b) => comparePages(a, b, priority, true))

  const out = [
    `# ${site.name}`,
    '',
    `> ${oneLine(site.description)}`,
    '',
    `This file contains the full ${site.name} documentation as Markdown, concatenated into a single document for LLM ingestion.`,
    '',
  ]

  for (const page of ordered) {
    const title = oneLine(page.title) || page.rel
    const body = stripLeadingH1(page.markdown || '').replace(/\s+$/, '')
    const description = oneLine(page.description)

    out.push('---', '', `# ${title}`, '')
    if (description) out.push(`> ${description}`, '')
    out.push(`Source: ${site.url}${page.route}`, '')
    if (body) out.push(absolutizeLinks(body, page, routeMap, site.url), '')
  }

  return out.join('\n').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
