// 初始化或更新 Tauri Android 模板后，从仓库根目录运行 node scripts/prepare-mobile-android.mjs。
// 仅替换当前版本的原始模板。遇到本机改动先停下，保留两个文件供对照。
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../packages/app/src-tauri/", import.meta.url));
const main = join(root, "gen/android/app/src/main");
const templates = [
  ["AndroidManifest.xml", "961481e351be41e725f9e5f3ce15508fc1ca2fe97607579041fa65fbd137b042"],
  ["java/com/bettersageread/dev/MainActivity.kt", "8c866161fed843127652b6e96331a17f7b59073be89152bbe867b3f8151417d1"],
];
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const writes = [];
for (const [name, template] of templates) {
  const target = join(main, name);
  const current = read(target);
  const source = read(join(root, "android", basename(name)));
  if (current === source) continue;
  if (createHash("sha256").update(current).digest("hex") !== template) {
    throw new Error(`${name} 与已知 Tauri 模板不同，请先合并本地更改。未写入任何文件。`);
  }
  writes.push({ target, source });
}
for (const { target, source } of writes) writeFileSync(target, source);
console.log(`已同步 ${writes.length} 个 Android 源文件`);
