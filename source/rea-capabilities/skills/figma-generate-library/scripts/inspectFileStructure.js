/**
 * Read one inventory per use_figma call. The default reads only page metadata.
 * Components require an exact pageId and activate that page once; no page loop
 * or restoration occurs. Values and property bundles are never read here.
 * @param {{section?: 'pages'|'variables'|'components'|'textStyles'|'effectStyles', pageId?: string}} [options]
 * @returns {Promise<object>}
 */
async function inspectFileStructure({ section = 'pages', pageId } = {}) {
  switch (section) {
    case 'pages':
      return {
        section,
        pages: figma.root.children.map(page => ({ id: page.id, name: page.name, childCount: page.children.length })),
      }
    case 'variables': {
      const collections = await figma.variables.getLocalVariableCollectionsAsync()
      return {
        section,
        variableCollections: collections.map(collection => ({
          id: collection.id,
          name: collection.name,
          modes: collection.modes.map(mode => ({ modeId: mode.modeId, name: mode.name })),
          variableCount: collection.variableIds.length,
        })),
      }
    }
    case 'components': {
      if (!pageId) throw new Error('inspectFileStructure: components require an exact pageId from the pages inventory.')
      const page = await figma.getNodeByIdAsync(pageId)
      if (!page || page.type !== 'PAGE') throw new Error('inspectFileStructure: pageId must resolve to a PAGE.')
      await figma.setCurrentPageAsync(page)
      const found = page.findAllWithCriteria({ types: ['COMPONENT_SET', 'COMPONENT'] })
      return {
        section,
        pageId: page.id,
        componentSets: found.filter(node => node.type === 'COMPONENT_SET' || node.parent?.type !== 'COMPONENT_SET').map(node => ({
          id: node.id,
          name: node.name,
          type: node.type,
          variantCount: node.type === 'COMPONENT_SET' ? node.children.length : 1,
        })),
      }
    }
    case 'textStyles': {
      const styles = await figma.getLocalTextStylesAsync()
      return { section, textStyles: styles.map(style => ({ id: style.id, name: style.name, type: style.type })) }
    }
    case 'effectStyles': {
      const styles = await figma.getLocalEffectStylesAsync()
      return { section, effectStyles: styles.map(style => ({ id: style.id, name: style.name, type: style.type })) }
    }
    default:
      throw new Error('inspectFileStructure: unsupported section. Choose pages, variables, components, textStyles, or effectStyles.')
  }
}
