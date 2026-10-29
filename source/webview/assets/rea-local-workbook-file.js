/** Enable the original file-backed workbook editor for an exact local workspace XLSX. */
export function canEditLocalWorkbookFile({ providerAvailable, hostId, threadId,
  workspaceRoot, path, artifactType, importKind, isAttachmentPreview,
  isHistoricalVersion, templateSkill, libraryFile, chatGptFile, providerFile,
  openSource, workspaceFiles, artifactDocuments }) {
  if (providerAvailable !== true || hostId !== 'local'
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(threadId ?? '')
    || artifactType !== 'spreadsheet' || importKind !== 'xlsx' || openSource !== 'manual'
    || isAttachmentPreview || isHistoricalVersion || templateSkill != null
    || libraryFile != null || chatGptFile != null || providerFile != null
    || typeof workspaceFiles?.read !== 'function' || typeof workspaceFiles?.write !== 'function'
    || typeof artifactDocuments?.bindToExactFile !== 'function') return false;
  const canonical = value => typeof value === 'string' && value.startsWith('/') && !value.includes('\0')
    && !value.split('/').some(part => part === '.' || part === '..');
  if (!canonical(path) || !canonical(workspaceRoot) || !path.toLowerCase().endsWith('.xlsx')) return false;
  const root = workspaceRoot.replace(/\/+$/, '') || '/';
  return path !== root && path.startsWith(root === '/' ? '/' : root + '/');
}
