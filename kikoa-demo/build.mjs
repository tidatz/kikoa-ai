import { mkdir, copyFile, cp } from 'node:fs/promises';
const folder = new URL('./dist/', import.meta.url);
await mkdir(folder,{recursive:true});
for(const name of ['index.html','app.js','styles.css']) {
  await copyFile(new URL(name,import.meta.url),new URL(name,folder));
}
for(const name of ['assets','templates']) {
  await cp(new URL(name,import.meta.url),new URL(name,folder),{recursive:true});
}
