// Cross-channel editor draft preservation. Drafts are scoped to the exact
// channel/account/document and carry rule/build fingerprints, so a snapshot
// from another account or an older renderer can never be restored silently.

const assetQuery = new URL(import.meta.url).search;
const { parsePath } = await import('./rule-packs/url.js' + assetQuery);
const { EDITOR_EVENTS } = await import('./events.js' + assetQuery);

const DRAFT_KEY_PREFIX = 'fbif_draft:';
const INDEX_KEY_PREFIX = 'fbif_draft_index:';
const LEGACY_KEY_PREFIX = 'fbif_session_snapshot_';
const SCHEMA_VERSION = 2;
const EDITOR_SNAPSHOT_SCHEMA_VERSION = 1;
const MAX_BYTES = 4 * 1024 * 1024;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const DEGRADED_COPY_MESSAGE = '文章内容过大，仅恢复了预览。请重新导入后再复制。';

let activeDocumentID = '';
let activeDocumentCreatedAt = '';
let pendingRestore = null;
// 正要放回旧草稿、打开后又没清过稿的账号。它的预览空着只是在等规则、让着正在导入的新稿，或弹着提示等人选，离开时草稿要留着。
// 从别的渠道带着稿过来的不放旧草稿，不标。
let unclearedAccount = '';
let rulesArrived = false;
// 编辑器接进来的引擎和提示：capture() 取快照、restore(snap) 放回、rerender() 按当前规则重排、
// importing() 正在导入新稿、showing() 预览里已有文章；
// onNotice({ mismatches } | null) 旧草稿规则或版本对不上时让人选「恢复原稿」还是「按当前规则重排」。
let editor = { capture: null, restore: null, rerender: null, importing: () => false, showing: () => false, onNotice: () => {} };

export function connectSessionRestore({ capture, restore, rerender, importing, showing, onNotice } = {}) {
  editor = {
    capture: typeof capture === 'function' ? capture : null,
    restore: typeof restore === 'function' ? restore : null,
    rerender: typeof rerender === 'function' ? rerender : null,
    importing: typeof importing === 'function' ? importing : () => false,
    showing: typeof showing === 'function' ? showing : () => false,
    onNotice: typeof onNotice === 'function' ? onNotice : () => {},
  };
  unclearedAccount = '';
  rulesArrived = false;
}

function activeAccountID() {
  return String(globalThis.window?._activeRulePack?.id || '').trim();
}

function storage() {
  return globalThis.sessionStorage;
}

function encodeKeyPart(value) {
  return encodeURIComponent(String(value || '').trim());
}

function indexKey(channel, accountID) {
  return INDEX_KEY_PREFIX + encodeKeyPart(channel) + ':' + encodeKeyPart(accountID);
}

function draftKey(channel, accountID, documentID) {
  return DRAFT_KEY_PREFIX + encodeKeyPart(channel) + ':' + encodeKeyPart(accountID) + ':' + encodeKeyPart(documentID);
}

function currentChannel() {
  const p = globalThis.location?.pathname || globalThis.window?.location?.pathname || '';
  return parsePath(p)?.channel || null;
}

function stableSerialize(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (seen.has(value)) return '"[Circular]"';
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    result = '[' + value.map(item => stableSerialize(item, seen)).join(',') + ']';
  } else {
    result = '{' + Object.keys(value).sort().map(key => (
      JSON.stringify(key) + ':' + stableSerialize(value[key], seen)
    )).join(',') + '}';
  }
  seen.delete(value);
  return result;
}

// beforeunload capture must stay synchronous, so use a deterministic lightweight
// fingerprint rather than asynchronous Web Crypto. Account, revision and build
// are checked alongside it; this is an identity guard, not a security signature.
function fingerprint(value) {
  const text = typeof value === 'string' ? value : stableSerialize(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return 'fnv1a32-' + hash.toString(16).padStart(8, '0');
}

function rendererBuild() {
  const info = globalThis.window?.__APP_BUILD_INFO || {};
  return String(info.build || info.commit || info.asset_version || 'unknown');
}

function currentDraftContext(channel) {
  const win = globalThis.window;
  const accountID = activeAccountID();
  if (!channel || !accountID) return null;
  const active = win?._activeConfig || {};
  const preset = active.preset || {};
  const configHash = fingerprint({ config: active.config || {}, behavior: active.behavior || {} });
  return {
    channel,
    accountID,
    ruleID: String(preset.id || 'local'),
    ruleRevision: String(preset.version || preset.revision || preset.updated_at || configHash),
    configHash,
    rendererBuild: rendererBuild(),
  };
}

function newDocumentID() {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  } catch {}
  return 'draft-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function safeGetEditorSnapshot() {
  if (!editor.capture) return null;
  try {
    return editor.capture();
  } catch (error) {
    console.warn('[session-restore] capture failed:', error);
    return null;
  }
}

function byteLength(text) {
  try {
    return new TextEncoder().encode(text).byteLength;
  } catch {
    return text.length * 2;
  }
}

function downgradeEditorSnapshot(snap) {
  return {
    schema_version: snap.schema_version,
    timestamp: snap.timestamp,
    closure_state: {
      article_html: '',
      article_copy: '',
      footer_html: '',
      footer_copy: '',
      copy_unavailable_reason: DEGRADED_COPY_MESSAGE,
      plain_text_copy: null,
      is_repost: false,
      source_is_docx: false,
      failed_srcs: [],
      upload_done: false,
    },
    dom: snap.dom,
    host_state: snap.host_state,
    degraded: true,
    degraded_reason: DEGRADED_COPY_MESSAGE,
  };
}

function sourceHash(editorSnapshot) {
  const state = editorSnapshot?.closure_state || {};
  return fingerprint(state.last_render_input || state.article_session?.input || {
    title: editorSnapshot?.dom?.title_input_value || editorSnapshot?.dom?.article_title_text || '',
    importValue: editorSnapshot?.dom?.import_input_value || '',
  });
}

function artifactHash(editorSnapshot) {
  const state = editorSnapshot?.closure_state || {};
  return fingerprint({
    article: state.article_copy || state.article_html || '',
    footer: state.footer_copy || state.footer_html || '',
    preview: editorSnapshot?.dom?.content_area_html || '',
  });
}

function makeEnvelope(context, editorSnapshot) {
  const now = Date.now();
  if (!activeDocumentID) activeDocumentID = newDocumentID();
  if (!activeDocumentCreatedAt) activeDocumentCreatedAt = new Date(now).toISOString();
  return {
    schema_version: SCHEMA_VERSION,
    document_id: activeDocumentID,
    channel: context.channel,
    account_id: context.accountID,
    rule_id: context.ruleID,
    rule_revision: context.ruleRevision,
    config_hash: context.configHash,
    renderer_build: context.rendererBuild,
    created_at: activeDocumentCreatedAt,
    expires_at: new Date(now + DRAFT_TTL_MS).toISOString(),
    source_hash: sourceHash(editorSnapshot),
    artifact_hash: artifactHash(editorSnapshot),
    editor_snapshot: editorSnapshot,
  };
}

function parseJSON(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

function readIndex(store, key) {
  const value = parseJSON(store.getItem(key));
  return value && typeof value.document_id === 'string' ? value : null;
}

function isReprintReviewPage() {
  const search = globalThis.location?.search || globalThis.window?.location?.search || '';
  if (!search) return false;
  try {
    return new URLSearchParams(search).has('publish_job');
  } catch {
    return false;
  }
}

export function captureChannel(channel) {
  // 自动转载审改页（?publish_job=<id>）的内容归服务端任务管理，绝不写入手动编辑器的本地草稿存储，
  // 也不覆盖用户在手动编辑器里未发完的草稿。
  if (isReprintReviewPage()) return false;
  const context = currentDraftContext(channel);
  if (!context) return false;
  const editorSnapshot = safeGetEditorSnapshot();
  if (!editorSnapshot) return false;
  if (!editorSnapshot.dom?.preview_visible) {
    if (context.accountID !== unclearedAccount) clearChannel(channel);
    return false;
  }

  let envelope = makeEnvelope(context, editorSnapshot);
  let serialized = JSON.stringify(envelope);
  if (byteLength(serialized) > MAX_BYTES) {
    const degraded = downgradeEditorSnapshot(editorSnapshot);
    envelope = {
      ...makeEnvelope(context, degraded),
      degraded: true,
      degraded_reason: DEGRADED_COPY_MESSAGE,
    };
    serialized = JSON.stringify(envelope);
    console.warn('[session-restore] snapshot exceeds %d bytes, degraded to DOM-only', MAX_BYTES);
  }

  const store = storage();
  if (!store) return false;
  const pointerKey = indexKey(channel, context.accountID);
  const previous = readIndex(store, pointerKey);
  const key = draftKey(channel, context.accountID, envelope.document_id);
  try {
    // Draft first, pointer second: a quota failure cannot leave an index pointing
    // at a document that was never persisted.
    store.setItem(key, serialized);
    store.setItem(pointerKey, JSON.stringify({
      document_id: envelope.document_id,
      expires_at: envelope.expires_at,
    }));
    store.removeItem(LEGACY_KEY_PREFIX + channel);
    if (previous && previous.document_id !== envelope.document_id) {
      store.removeItem(draftKey(channel, context.accountID, previous.document_id));
    }
    return true;
  } catch (error) {
    console.warn('[session-restore] sessionStorage.setItem failed:', error);
    return false;
  }
}

function discardEnvelope(channel, accountID, documentID) {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(draftKey(channel, accountID, documentID));
    store.removeItem(indexKey(channel, accountID));
  } catch {}
}

function envelopeIntegrityOK(envelope) {
  const editorSnapshot = envelope?.editor_snapshot;
  return !!(
    editorSnapshot &&
    editorSnapshot.schema_version === EDITOR_SNAPSHOT_SCHEMA_VERSION &&
    envelope.source_hash === sourceHash(editorSnapshot) &&
    envelope.artifact_hash === artifactHash(editorSnapshot)
  );
}

function compatibilityMismatches(envelope, context) {
  const mismatches = [];
  if (envelope.renderer_build !== context.rendererBuild) mismatches.push('版本');
  if (envelope.rule_id !== context.ruleID || envelope.rule_revision !== context.ruleRevision) mismatches.push('规则');
  if (envelope.config_hash !== context.configHash) mismatches.push('配置');
  return Array.from(new Set(mismatches));
}

function restoreEnvelope(envelope) {
  if (!editor.restore) return false;
  try {
    const restored = editor.restore(envelope.editor_snapshot) === true;
    if (restored) {
      activeDocumentID = envelope.document_id;
      activeDocumentCreatedAt = envelope.created_at;
    }
    return restored;
  } catch (error) {
    console.warn('[session-restore] restore failed:', error);
    return false;
  }
}

function removeRestoreNotice() {
  editor.onNotice(null);
}

// 确认期间可能已换号、换渠道或重新保存。只接受初检通过的原始快照。
function currentPendingEnvelope(serialized) {
  try {
    const context = currentDraftContext(currentChannel());
    const envelope = parseJSON(serialized);
    if (!context || !envelope || envelope.channel !== context.channel ||
        envelope.account_id !== context.accountID) return null;
    const store = storage();
    if (!store) return null;
    const { channel, accountID } = context;
    const pointer = readIndex(store, indexKey(channel, accountID));
    if (pointer?.document_id !== envelope.document_id) return null;
    if (store.getItem(draftKey(channel, accountID, envelope.document_id)) !== serialized) return null;
    const expiresAt = Date.parse(envelope.expires_at);
    return Number.isFinite(expiresAt) && expiresAt > Date.now() ? envelope : null;
  } catch {
    return null;
  }
}

export async function restorePending(useCurrentRules = false) {
  const pending = pendingRestore;
  if (!pending) return false;
  const envelope = currentPendingEnvelope(pending.serialized);
  if (!envelope) {
    pendingRestore = null;
    removeRestoreNotice();
    return false;
  }
  const restored = restoreEnvelope(envelope);
  if (!restored) return false;
  pendingRestore = null;
  removeRestoreNotice();
  if (useCurrentRules && editor.rerender) {
    await editor.rerender({ __detailedOutcome: true });
  }
  return true;
}

async function waitForActiveRules() {
  const ready = globalThis.window?._activeRuleReadyPromise;
  if (!ready || typeof ready.then !== 'function') return;
  try { await ready; } catch {}
}

export async function restoreChannel(channel) {
  const opened = editor;
  unclearedAccount = activeAccountID();
  await waitForActiveRules();
  // 等的工夫换了编辑器，那边自己会恢复。
  if (opened !== editor) return false;
  rulesArrived = true;
  unclearedAccount = activeAccountID();
  return putBackDraft(channel);
}

// 规则回来时放一次。正在导入新稿就先让着，没导成再放；清过稿或新稿已经排好，就不放了，也不弹旧提示。
function putBackDraft(channel) {
  if (!rulesArrived || unclearedAccount !== activeAccountID() || editor.importing() || editor.showing()) return false;
  const context = currentDraftContext(channel);
  if (!context || !editor.restore) return false;
  const store = storage();
  if (!store) return false;
  try { store.removeItem(LEGACY_KEY_PREFIX + channel); } catch {}

  let pointer;
  try { pointer = readIndex(store, indexKey(channel, context.accountID)); } catch { return false; }
  if (!pointer) return false;
  const key = draftKey(channel, context.accountID, pointer.document_id);
  let serialized;
  try { serialized = store.getItem(key); } catch { return false; }
  const envelope = parseJSON(serialized);
  if (!envelope || envelope.schema_version !== SCHEMA_VERSION ||
      envelope.channel !== channel || envelope.account_id !== context.accountID ||
      envelope.document_id !== pointer.document_id || !envelopeIntegrityOK(envelope)) {
    discardEnvelope(channel, context.accountID, pointer.document_id);
    return false;
  }
  const expiresAt = Date.parse(envelope.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    discardEnvelope(channel, context.accountID, pointer.document_id);
    return false;
  }

  const mismatches = compatibilityMismatches(envelope, context);
  if (mismatches.length) {
    pendingRestore = { serialized, mismatches };
    globalThis.window._sessionRestoreLastRejection = {
      document_id: envelope.document_id,
      reasons: mismatches.slice(),
    };
    editor.onNotice({ mismatches: mismatches.slice() });
    return false;
  }
  return restoreEnvelope(envelope);
}

export function clearChannel(channel) {
  if (!channel) return;
  unclearedAccount = '';
  const accountID = activeAccountID();
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(LEGACY_KEY_PREFIX + channel);
    if (accountID) {
      const pointerKey = indexKey(channel, accountID);
      const pointer = readIndex(store, pointerKey);
      if (pointer) store.removeItem(draftKey(channel, accountID, pointer.document_id));
      store.removeItem(pointerKey);
    }
  } catch {}
  activeDocumentID = '';
  activeDocumentCreatedAt = '';
  pendingRestore = null;
  removeRestoreNotice();
}

export function clearCurrentChannel() {
  const channel = currentChannel();
  if (!channel) return false;
  clearChannel(channel);
  return true;
}

export function bindChannelSwitcher() {
  const win = globalThis.window;
  if (!win || win._sessionRestoreBound) return;
  win._sessionRestoreBound = true;
  win.addEventListener('beforeunload', () => {
    const channel = currentChannel();
    if (channel) captureChannel(channel);
  });
  win.addEventListener(EDITOR_EVENTS.inputStarted, () => {
    activeDocumentID = newDocumentID();
    activeDocumentCreatedAt = new Date().toISOString();
    pendingRestore = null;
    removeRestoreNotice();
  });
  for (const name of [EDITOR_EVENTS.inputFailed, EDITOR_EVENTS.inputCancelled]) {
    win.addEventListener(name, () => { putBackDraft(currentChannel()); });
  }
  win.addEventListener(EDITOR_EVENTS.cleared, () => {
    clearCurrentChannel();
  });
}

export async function restoreCurrentChannel() {
  const channel = currentChannel();
  if (!channel) return false;
  return restoreChannel(channel);
}
