import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const root = fileURLToPath(new URL("../", import.meta.url));
const store = join(root, "node_modules/.pnpm");
const pkg = readdirSync(store).find((name) => name.startsWith("esbuild@"));
const esbuild = await import(pathToFileURL(join(store, pkg, "node_modules/esbuild/lib/main.js")).href);
const build = await esbuild.build({
  entryPoints: [join(root, "packages/app/src/services/transformers/footnote.ts")],
  bundle: true,
  format: "esm",
  write: false,
});
const { footnoteTransformer } = await import(
  `data:text/javascript;base64,${Buffer.from(build.outputFiles[0].contents).toString("base64")}`
);
const dom = new JSDOM();
globalThis.DOMParser = dom.window.DOMParser;
globalThis.XMLSerializer = dom.window.XMLSerializer;
const transform = (content) => footnoteTransformer.transform({ content });
const tex = String.raw`\text{n&lt;a epub:type="noteref" id="fnref_3" href="#fn_3"&gt;①&lt;/a&gt;}`;
const chapter = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
<math xmlns="http://www.w3.org/1998/Math/MathML" alttext="${tex.replaceAll('"', "&quot;")}">
<mrow><mtext>n<a>①</a></mtext></mrow><annotation encoding="application/x-tex">${tex}</annotation></math>
<p id="fn_3"><a href="#fnref_3">①</a> Note</p></body></html>`;
const result = await transform(chapter);
const doc = new DOMParser().parseFromString(result, "application/xhtml+xml");
assert.ok(!doc.querySelector("parsererror"));
const ref = doc.getElementById("fnref_3");
assert.equal(ref.namespaceURI, "http://www.w3.org/1999/xhtml");
assert.equal(ref.getAttribute("href"), "#fn_3");
assert.equal(ref.getAttribute("epub:type"), "noteref");
assert.equal(ref.textContent, "①");
assert.equal(doc.querySelector("annotation").textContent, String.raw`\text{n①}`);
assert.equal(doc.querySelector("math").getAttribute("alttext"), String.raw`\text{n①}`);
assert.equal(await transform(result), result);
for (const unchanged of [
  chapter.replace('id="fn_3"', 'id="fn_4"'),
  chapter.replace("#fnref_3", "#fnref_4"),
  chapter.replace("<a>①", "<a>②"),
  chapter.replace("<a>①", '<a href="#existing">①'),
  chapter.replaceAll("#fn_3", "https://example.org"),
  chapter.replaceAll("#fn_3", "#fn_8"),
  chapter.replace("<p ", '<i id="fnref_3"/><p '),
  chapter.replace("<p ", '<i id="fn_3"/><p '),
  chapter.replace("</html>", ""),
])
  assert.equal(await transform(unchanged), unchanged);
dom.window.close();
console.log("PASS 公式内脚注需与同章回链匹配，保留原始编号，不引入外链");
