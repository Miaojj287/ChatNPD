# Figma design-system helper resources

This standalone skill contains its eight JavaScript helpers and seven domain references. Install `figma-use` alongside it in the same `skills/` parent directory: the companion provides the Plugin API rules, its full local type reference, and the linked gotchas. Existing companion skills should be completed by the host's normal skill installation flow; do not overwrite user-edited skills automatically.

## Runtime and service dependencies

The `scripts/*.js` files declare functions to embed into an authorized `use_figma` script. They are not Node CLI programs and do not import an SDK or connect to Figma by themselves. The local files require no npm packages. Actual file reads and mutations require a connected Figma tool that exposes the documented Plugin API, the user's own authorization, access to the target file, and appropriate editor mode. Library search and Code Connect need their corresponding tools and repository setup. Documentation creation additionally requires Inter Bold, Regular, and Medium; the helper checks their availability before creating the page.

Each `use_figma` call must load `figma-use`. Run the design-system workflow sequentially as specified in `SKILL.md`; that workflow's rule takes precedence over the companion's general parallel-page examples. The creation helpers select their page themselves, so do not also call `setCurrentPageAsync` before them. `cleanupOrphans` can switch away from a page that is being removed; supply only exact IDs from the state ledger and inspect its output before retrying.

## Reading and returning IDs

Read the helper file and embed its function body in the tool script, then call it with explicit inputs. Map live collection, node and variable objects from creation helpers to IDs and the small required metadata before returning.

```js
// After embedding scripts/createVariableCollection.js:
const result = await createVariableCollection('Spacing', ['Value'])
return { collectionId: result.collection.id, modeIds: result.modeIds }
```

```js
// After embedding scripts/createSemanticTokens.js:
const result = await createSemanticTokens(collection, modeIds, tokenMap)
return { variableIds: Object.fromEntries(Object.entries(result.variables).map(([name, variable]) => [name, variable.id])) }
```

```js
// After embedding scripts/createComponentWithVariants.js:
const result = await createComponentWithVariants(config)
return { createdNodeIds: [result.componentSet.id, ...result.variants.map(node => node.id)], variantCount: result.variants.length }
```

For documentation, return the new page ID and all descendant IDs after the helper and each `contentFn` complete; `frameIds` alone does not include the header or text nodes. Validate only the agreed node IDs.

```js
// After embedding scripts/validateCreation.js:
return await validateCreation([{ nodeId: '1:2', expectedName: 'Button', expectedType: 'COMPONENT_SET', expectedChildCount: 4 }])
```

`inspectFileStructure()` defaults to page metadata. Use one `section` per call: `pages`, `variables`, `components`, `textStyles`, or `effectStyles`. For components, pass an exact `pageId` from the page list. This helper selects that page once, does not restore it, and returns only that page's component metadata. Resolve selected style/variable IDs in later focused calls for details. Measure the serialized return for large inventories before returning, as required by `figma-use`.

## Source and verification boundary

Resources were restored from the matching public Figma plugin cache, version `17.0.0`. The complete source digest list and intentional adaptations are in `resource-provenance.json`. The restored files are not claimed as members of the fixed desktop ASAR. Six helper files are unchanged; `validateCreation.js` uses the type reference's asynchronous node lookup, and `inspectFileStructure.js` uses separate inventories, one exact component page, and asynchronous style APIs.

Local syntax, import/context checks and self-owned fixtures can verify file completeness and helper structure. They do not prove a connection, a successful remote write, visual fidelity, or Figma authorization. Those steps remain service-dependent until actually run against the user's target file.
