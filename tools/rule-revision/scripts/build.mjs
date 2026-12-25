// app/index.html + app/main.js + src/*.js → dist/규정개정도우미.html (파일 하나, 인터넷 없이 동작)
// 사용: node scripts/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const order = [];
const seen = new Set();

function visit(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/^import\s+(?:[^'"]+\s+from\s+)?['"](\.[^'"]+)['"];?$/gm)) visit(path.resolve(path.dirname(file), m[1]));
  order.push(file);
}

function transform(file) {
  let src = fs.readFileSync(file, 'utf8');
  const exports = [];
  const id = (f) => JSON.stringify(path.relative(root, f).replace(/\\/g, '/'));
  src = src.replace(/^import\s+\*\s+as\s+(\w+)\s+from\s+['"]([^'"]+)['"];?$/gm, (_, ns, p) => `const ${ns} = __m[${id(path.resolve(path.dirname(file), p))}];`);
  src = src.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?$/gm, (_, names, p) => {
    const list = names.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\s+as\s+/, ': '));
    return `const { ${list.join(', ')} } = __m[${id(path.resolve(path.dirname(file), p))}];`;
  });
  src = src.replace(/^export\s+\{([^}]+)\};?$/gm, (_, names) => { exports.push(...names.split(',').map((s) => s.trim()).filter(Boolean)); return ''; });
  src = src.replace(/^export\s+(async\s+function|function\*?|class|const|let)\s+(\w+)/gm, (_, kw, name) => { exports.push(name); return `${kw} ${name}`; });
  if (/^\s*(import|export)\s/m.test(src)) throw new Error(`${file}: 처리하지 못한 import/export가 있습니다.`);
  return `__m[${id(file)}] = (() => {\n${src}\nreturn { ${exports.join(', ')} };\n})();\n`;
}

visit(path.join(root, 'app/main.js'));
const bundle = `const __m = {};\n${order.map(transform).join('\n')}`.replace(/<\/script/gi, '<\\/script');
const html = fs.readFileSync(path.join(root, 'app/index.html'), 'utf8');
const tagRe = /<script type="module" src="main\.js"><\/script>/;
if (!tagRe.test(html)) throw new Error('index.html에 main.js 스크립트 태그가 없습니다.');
const out = html.replace(tagRe, () => `<script type="module">\n${bundle}</script>`);
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const target = path.join(root, 'dist', '규정개정도우미.html');
fs.writeFileSync(target, out);
console.log(`${path.relative(root, target)} (${(out.length / 1024).toFixed(0)} KB, 모듈 ${order.length}개)`);
