import { useState } from 'react';
import { Text, StyleProp, TextStyle } from 'react-native';
import { WebView } from 'react-native-webview';
import { API_ORIGIN, resolveMediaUrl } from '../lib/mediaUrl';
import { useThemeStore } from '../store/theme';

const LATEX_RE = /\$|\\frac|\\sqrt|\\left|\\right|\\cdot|\\times|\\div|\\pm|\\leq|\\geq|\\neq|\\pi|\\alpha|\\beta|\\theta|\\sigma|\\mu|\\sum|\\int|\\infty|\\\(|\\\[/;
const HTML_TAG_RE = /<[a-zA-Z][^>]*>/;
const TABLE_SEP_RE = /\|\s*[-:]{2,}\s*(?:\|\s*[-:]{2,}\s*)+\|/;

function hasLatex(text: string): boolean {
  return LATEX_RE.test(text);
}

function hasHtml(text: string): boolean {
  return HTML_TAG_RE.test(text);
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<p[^>]*>/gi, '')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function convertInlineTable(line: string): string {
  const sepMatch = TABLE_SEP_RE.exec(line);
  if (!sepMatch) return line;

  const beforeSep = line.slice(0, sepMatch.index);
  const afterSep = line.slice(sepMatch.index + sepMatch[0].length).trim();

  const firstPipe = beforeSep.indexOf('|');
  if (firstPipe === -1) return line;

  const textBefore = beforeSep.slice(0, firstPipe).trim();
  const headerStr = beforeSep.slice(firstPipe).trim();
  if (!headerStr.startsWith('|') || !headerStr.endsWith('|')) return line;

  const headers = headerStr.slice(1, -1).split('|').map(c => c.trim());
  const colCount = headers.length;
  if (colCount === 0) return line;

  let html = '<table><thead><tr>';
  headers.forEach(h => { html += `<th>${h}</th>`; });
  html += '</tr></thead><tbody>';

  if (afterSep.startsWith('|') && afterSep.endsWith('|')) {
    const cells = afterSep.slice(1, -1).split('|').map(c => c.trim());
    for (let j = 0; j < cells.length; j += colCount) {
      const row = cells.slice(j, j + colCount);
      if (row.every(c => c === '')) continue;
      html += '<tr>';
      row.forEach(c => { html += `<td>${c}</td>`; });
      html += '</tr>';
    }
  }

  html += '</tbody></table>';
  return (textBefore ? `<p>${textBefore}</p>` : '') + html;
}

function convertMarkdownTables(text: string): string {
  if (!TABLE_SEP_RE.test(text)) return text;
  return text.split('\n').map(line => {
    if (TABLE_SEP_RE.test(line)) return convertInlineTable(line);
    return line;
  }).join('\n');
}

function makeHtml(text: string, fontSize: number, color: string, dark: boolean): string {
  const line = dark ? '#30363D' : '#CBD5E1';
  const head = dark ? '#21262D' : '#F1F5F9';
  const zebra = dark ? '#161B22' : '#F8FAFC';
  // Convert markdown tables to HTML before injecting
  const withTables = convertMarkdownTables(text);
  // Strip dangerous HTML while preserving safe formatting tags and LaTeX.
  const sanitized = withTables
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
    .replace(/<object\b[^<]*(?:(?!<\/object>)<[^<]*)*<\/object>/gi, '')
    .replace(/\s+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '')
    .replace(/href\s*=\s*["']?\s*javascript:/gi, 'href="#"')
    .replace(/src\s*=\s*["']?\s*javascript:/gi, 'src="#"');
  // Only escape bare & that are not already part of an HTML entity.
  const withAbsoluteImages = sanitized.replace(
    /(<img\b[^>]*?\ssrc\s*=\s*)(["'])(?!https?:|data:|file:|blob:|#)([^"']+)\2/gi,
    (_m, pre, quote, url) => `${pre}${quote}${resolveMediaUrl(url) ?? url}${quote}`,
  );
  const content = withAbsoluteImages.replace(/&(?![a-zA-Z#][a-zA-Z0-9]*;)/g, '&amp;');

  return `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<base href="${API_ORIGIN}/">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js" onload="renderMath()"></script>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  background: transparent;
  font-family: -apple-system, BlinkMacSystemFont, sans-serif;
  font-size: ${fontSize}px;
  color: ${color};
  line-height: 1.55;
  word-break: break-word;
}
p { margin: 0 0 6px 0; }
img { max-width: 100%; height: auto; display: block; border-radius: 6px; margin: 8px 0; }
table { border-collapse: collapse; width: 100%; margin: 8px 0; font-size: 0.92em; }
th, td { border: 1px solid ${line}; padding: 6px 10px; text-align: left; }
th { background: ${head}; font-weight: 700; }
tr:nth-child(even) td { background: ${zebra}; }
.katex { font-size: 1em; }
.katex-display { margin: 6px 0; }
</style>
</head><body>
<div id="c">${content}</div>
<script>
var lastH = 0;
function post() {
  var h = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.getElementById('c').scrollHeight
  ) + 4;
  // Only grow: images decoding late must never shrink the view to a sliver.
  if (h > lastH && window.ReactNativeWebView) {
    lastH = h;
    window.ReactNativeWebView.postMessage(String(h));
  }
}
function renderMath() {
  try {
    if (window.renderMathInElement) {
      renderMathInElement(document.getElementById('c'), {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\\\(', right: '\\\\)', display: false },
          { left: '\\\\[', right: '\\\\]', display: true }
        ],
        throwOnError: false
      });
    }
  } catch (e) {}
  post();
}
// Measure as soon as there is layout, then again on every event that can
// change it. KaTeX may never load (offline / blocked CDN) — the content must
// still be measured and shown, otherwise the question renders as a blank sliver.
post();
document.addEventListener('DOMContentLoaded', post);
window.addEventListener('load', post);
Array.prototype.forEach.call(document.images, function (img) {
  if (img.complete) { post(); return; }
  img.addEventListener('load', post);
  img.addEventListener('error', post);
});
if (window.ResizeObserver) {
  new ResizeObserver(post).observe(document.getElementById('c'));
}
[0, 60, 150, 350, 700, 1200, 2500].forEach(function (t) { setTimeout(post, t); });
</script>
</body></html>`;
}

interface Props {
  text: string;
  style?: StyleProp<TextStyle>;
  fontSize?: number;
  color?: string;
  numberOfLines?: number;
}

export function MathText({ text, style, fontSize = 17, color = '#0F172A', numberOfLines }: Props) {
  const [height, setHeight] = useState(Math.max(24, fontSize * 1.6));
  const dark = useThemeStore(s => s.isDark);

  if (!text) return null;

  // Use WebView for content with LaTeX formulas, HTML markup, or markdown tables
  if (hasLatex(text) || hasHtml(text) || TABLE_SEP_RE.test(text)) {
    return (
      <WebView
        style={[{ height, backgroundColor: 'transparent' }]}
        containerStyle={{ backgroundColor: 'transparent' }}
        source={{ html: makeHtml(text, fontSize, color, dark) }}
        scrollEnabled={false}
        showsVerticalScrollIndicator={false}
        onMessage={e => {
          const h = parseInt(e.nativeEvent.data, 10);
          if (!isNaN(h) && h > 0) setHeight(h);
        }}
        originWhitelist={['about:blank']}
      />
    );
  }

  // Plain text — strip any residual HTML entities
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {stripHtml(text)}
    </Text>
  );
}
