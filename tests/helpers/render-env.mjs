// 在 Node 里直接调排版模板：模板载入时读 window / localStorage / fetch，读 Word 还要 DOMParser、JSZip、createObjectURL。
// 先装再 import 模板（模板用 await import 载入）。
import { DOMParser as XmldomParser } from '@xmldom/xmldom';
import JSZip from 'jszip';

const emptyStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };

export function installRenderGlobals(windowProps = {}) {
  globalThis.window = { __APP_BUILD_INFO: { build: 'test' }, localStorage: emptyStorage, ...windowProps };
  globalThis.localStorage = emptyStorage;
  globalThis.fetch = async () => ({ ok: false, text: async () => '' });
}

// parser.js 只用到 querySelectorAll(标签名)，xmldom 没有，按标签名补上。
class DOMParserShim {
  parseFromString(xml, type) {
    const doc = new XmldomParser().parseFromString(xml, type);
    doc.querySelectorAll = selector => Array.from(doc.getElementsByTagName(selector));
    return doc;
  }
}

export function installDocxGlobals() {
  globalThis.DOMParser = DOMParserShim;
  globalThis.JSZip = JSZip;
  globalThis.URL.createObjectURL = blob => 'blob:test/' + (blob && blob.size || 0);
}
