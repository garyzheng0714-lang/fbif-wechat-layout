// 服务端照浏览器的 DOMParser：网页（text/html）用 linkedom，Word 里的 XML 用 xmldom（命名空间、localName 都对）。
// linkedom 和浏览器有两处不同，都会让排版接口和网页排出来不一样，这里补齐：
// 1. 不带 <html> 的片段（含只写了 <body> 的），浏览器放进 body，linkedom 的 body 是空的——底部区块的富文本
//    就被当成空的、退回旧文案。所以片段去掉 head/body 标签、补上外壳再解析（不补 doctype：浏览器解析
//    片段时也没有，页脚安全检查见到 doctype 会拒收）。
// 2. 字里有 &amp;、&nbsp; 这类写法时 linkedom 拆成几段字，浏览器是一段——一个链接会拆成几个，
//    只有一个不换行空格的那段还会被当成空白丢掉。所以解析完把相邻的字并成一段。
import { DOMParser as HTMLDOMParser } from 'linkedom';
import { DOMParser as XMLDOMParser } from '@xmldom/xmldom';

const WHOLE_DOCUMENT = /<!doctype|<html[\s>]/i;

export class BrowserLikeDOMParser {
  parseFromString(source, type) {
    if (/xml/i.test(String(type || ''))) {
      const doc = new XMLDOMParser().parseFromString(source, type);
      doc.querySelectorAll = selector => Array.from(doc.getElementsByTagName(selector));
      return doc;
    }
    const html = String(source == null ? '' : source);
    const doc = new HTMLDOMParser().parseFromString(WHOLE_DOCUMENT.test(html)
      ? html
      : `<html><head></head><body>${html.replace(/<\/?(?:head|body)\b[^>]*>/gi, '')}</body></html>`, type);
    if (doc.documentElement) doc.documentElement.normalize();
    return doc;
  }
}
