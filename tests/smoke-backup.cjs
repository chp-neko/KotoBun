// Build first. Uses only temporary profiles, synthetic learning records and mocked native dialogs.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const clip = {path:'D:/练习/第一集.mp4',start:1.1,end:2.2,cueStart:1,ja:'本を読む',zh:'读书',surface:'読む',
  word:'読む',kind:'单词',meaning:'读',reading:'よむ',learned:false,aiNotes:[{question:'Q',answer:'A',model:'local'}]}
const episode = 'subtrainer.episode.v1:' + clip.path.toLowerCase()
const archive = process.env.KOTOBUN_TEST_ARCHIVE
async function run() {
  const { app, BrowserWindow, dialog } = require('electron')
  let confirm = false
  dialog.showSaveDialog = async () => ({canceled:false,filePath:archive})
  dialog.showOpenDialog = async () => ({canceled:false,filePaths:[archive]})
  dialog.showMessageBox = async () => ({response:confirm ? 1 : 0})
  await import('../out/main/index.js')
  const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms))
  async function until(fn) {
    for(let i=0;i<160;i++) { const answer=await fn(); if(answer)return answer; await sleep(60) }
    throw Error('超时 '+String(fn))
  }
  const win=await until(()=>BrowserWindow.getAllWindows()[0])
  const js=cmd=>win.webContents.executeJavaScript(cmd)
  const ready=()=>until(()=>js('!!document.querySelector("nav button[title=设置]")'))
  async function refresh(click) {
    const loaded=new Promise(resolve=>win.webContents.once('did-finish-load',resolve))
    if(click)await click()
    else win.webContents.reload()
    await loaded
    await ready()
  }
  async function settings() {
    await js('document.querySelector("nav button[title=设置]").click()')
    await until(()=>js('!!document.querySelector(".backup-panel")'))
    await js('document.querySelector(".backup-panel").closest("details").open=true')
  }
  const button=i=>js('document.querySelectorAll(".backup-panel button")['+i+'].click()')
  const count=()=>js('document.querySelector(".backup-panel strong").textContent')
  const files=async (seed=false)=>js('('+async function(seed,episode,clip){
    const request=indexedDB.open('subtrainer-subtitles',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('files')
    const db=await new Promise((resolve,reject)=>{ request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error) })
    const tx=db.transaction('files','readwrite')
    const store=tx.objectStore('files')
    if(seed)store.put(new File([new Uint8Array([0,255,128])],'01.SRT'),[episode,'01.srt'])
    const get=store.getAll()
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve; tx.onabort=reject})
    db.close()
    const corpus=indexedDB.open('subtrainer-learning-library',1)
    corpus.onupgradeneeded=()=>corpus.result.createObjectStore('episodes')
    const cdb=await new Promise(resolve=>{corpus.onsuccess=()=>resolve(corpus.result)})
    const ctx=cdb.transaction('episodes','readwrite')
    const st=ctx.objectStore('episodes')
    if(seed)st.put({path:clip.path,offset:1,cues:[{id:0,start:1,end:2,ja:clip.ja,zh:clip.zh,other:''}]},clip.path.toLowerCase())
    const rows=st.getAll()
    await new Promise(resolve=>{ctx.oncomplete=resolve})
    cdb.close()
    return [Array.from(new Uint8Array(await get.result[0].arrayBuffer())),rows.result[0].cues[0].ja]
  }.toString()+')('+seed+','+JSON.stringify(episode)+','+JSON.stringify(clip)+')')
  await ready()
  if (process.env.KOTOBUN_PHASE==='source') {
    await js('localStorage.setItem("subtrainer.studyBook.v1",'+JSON.stringify(JSON.stringify([clip]))+')')
    await js('localStorage.setItem('+JSON.stringify(episode)+',JSON.stringify({position:7,offset:1,cueEdits:{a:{ja:"本"}}}))')
    await files(true)
    await refresh()
    await settings()
    assert.equal(await count(),'1')
    await button(0)
    await until(()=>js('document.querySelector(".backup-panel [role=status]")?.textContent.includes("已导出")'))
    assert.ok(fs.existsSync(archive))
    assert.equal(await js('localStorage.getItem("subtrainer.studyBook.v1")'),null)
  } else {
    await settings()
    assert.equal(await count(),'0')
    await button(1)
    await until(()=>js('!document.querySelector(".backup-panel button").disabled'))
    assert.equal(await count(),'0')
    confirm=true
    await refresh(()=>button(1))
    await settings()
    assert.equal(await count(),'1')
    assert.deepEqual(await files(),[[0,255,128],clip.ja])
    assert.equal(await js('JSON.parse(localStorage.getItem('+JSON.stringify(episode)+')).position'),7)
    await refresh()
    assert.deepEqual(JSON.parse(await js('(async()=> (await window.api.learning.open(null)).clips)()')),[clip])
  }
  console.log('通过学习数据迁移测试',process.env.KOTOBUN_PHASE)
  app.quit()
}
if (process.versions.electron) run().catch(e=>{console.error(e); require('electron').app.exit(1)})
else {
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'kotobun-backup-'))
  try {
    for(const phase of ['source','destination']) {
      const env={...process.env,KOTOBUN_PHASE:phase,SUBTRAINER_USER_DATA:path.join(dir,phase),KOTOBUN_TEST_ARCHIVE:path.join(dir,'学习.kotobun')}
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,stdio:'inherit',timeout:50000,windowsHide:true})
      assert.equal(result.status,0,String(result.error||'迁移阶段失败 '+phase))
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300}) }
}
