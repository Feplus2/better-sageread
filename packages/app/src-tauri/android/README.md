# Android 原生入口

这里保存返回键处理、EPUB 打开和分享入口。Tauri 生成的 Gradle 工程继续留在本机。首次从干净检出准备 Android 开发环境时，在仓库根目录运行以下命令。

```powershell
pnpm --filter app tauri android init --ci --skip-targets-install
node scripts/prepare-mobile-android.mjs
```

如已有 Gradle 工程，直接运行第二条。脚本只写入已识别的原始模板。两个文件均一致时可重复运行，遇到本地修改或模板更新会在写入前停止。需要调整入口时同步维护这里的源码，避免仅修改生成目录。
