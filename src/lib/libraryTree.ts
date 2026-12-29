import type { LibraryListing } from '../../electron/shared/ipc'

export interface LibraryFolder {
  path: string
  name: string
  source?: string
  folders: LibraryFolder[]
  videos: LibraryListing['videos']
}

function comparisonPath(path: string) {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function parentPath(path: string) {
  const clean = path.replace(/[\\/]+$/, '')
  const split = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'))
  if (split <= 0) return split === 0 ? clean[0] : clean
  return clean.slice(0, split === 2 && clean[1] === ':' ? 3 : split)
}

function within(path: string, folder: string) {
  return path === folder || path.startsWith(folder + '/')
}

const order = new Intl.Collator('zh-CN', { numeric: true })

export function buildLibraryTree(listing: LibraryListing): LibraryFolder[] {
  const nodes = new Map<string, LibraryFolder>()
  const roots: LibraryFolder[] = []
  const parents = listing.videos.map(video => parentPath(video.path))
  const sources = [...listing.folders, ...listing.videos.flatMap((video, i) => video.folder ? [] : [parents[i]])]
    .map(path => ({ path, key: comparisonPath(path) }))
    .sort((a, b) => a.key.length - b.key.length)

  function addFolder(path: string, root: string): LibraryFolder {
    const key = comparisonPath(path)
    const existing = nodes.get(key)
    if (existing) return existing
    const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path
    const node: LibraryFolder = { path, name, folders: [], videos: [] }
    nodes.set(key, node)
    if (key === comparisonPath(root)) roots.push(node)
    else addFolder(parentPath(path), root).folders.push(node)
    return node
  }

  for (const path of listing.folders) {
    const key = comparisonPath(path)
    const root = sources.find(candidate => within(key, candidate.key))?.path ?? path
    addFolder(path, root).source = path
  }
  for (const [i, video] of listing.videos.entries()) {
    const parent = parents[i]
    const key = comparisonPath(parent)
    const root = sources.find(candidate => within(key, candidate.key))?.path ?? parent
    addFolder(parent, root).videos.push(video)
  }

  for (const node of nodes.values()) {
    node.folders.sort((a, b) => order.compare(a.name, b.name))
    node.videos.sort((a, b) => order.compare(a.name, b.name))
  }
  return roots.sort((a, b) => order.compare(a.path, b.path))
}
