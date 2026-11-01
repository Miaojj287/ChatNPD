# Figma Plugin API reference resources

This standalone skill includes the full `references/plugin-api-standalone.d.ts`, its symbol index and all workflow references. The type file exports `PluginAPI`, node types, variable types and related API contracts. It is a local reference for reading and checking script API usage; it provides no implementation or Figma connection.

## Local use

Read the type index first, then search the declaration file for the exact API or node property. For a local TypeScript check, import the needed type from this directory, for example:

```ts
import type { PluginAPI } from './references/plugin-api-standalone'
declare const figma: PluginAPI
const node = await figma.getNodeByIdAsync('1:2')
```

Use a locally available TypeScript compiler to check such files. The skill itself needs no npm install for reference reading. Use the asynchronous node and style APIs declared in the type file. The declaration is the Figma tool's extended API contract and may include helpers beyond the public plugin API.

## Companion and service dependencies

Install `figma-generate-library` in the same `skills/` parent when following the design-system workflow or its linked token-creation reference. The Slides workflow requires the companion `figma-use-slides` skill. Preserve existing user-edited skills through the host's normal installation flow. These named companion dependencies are local skill dependencies and must be resolved before following their links.

All actual file inspection, rendering and mutation require a connected Figma tool, the user's own authorization, target-file permissions, and a supported editor mode. `use_figma` executes the embedded script in that host; the declaration file and references cannot execute it locally. Read permissions and library access vary with the target account. Do not infer “no design-system assets” when library search failed or was not attempted.

## Source and verification boundary

The resource set comes from matching public Figma plugin cache version `17.0.0`; original digests and adapted local documentation are recorded in `resource-provenance.json`. This source is separate from the fixed desktop ASAR. Local type compilation and fixture runs verify only the packaged local resources. Remote Figma success, layout reading and visual matching remain unverified until run through an authorized target connection.
