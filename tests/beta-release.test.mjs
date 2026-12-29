import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { workflow } from '../scripts/git-workflow.mjs'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs, runRelease } from '../scripts/release-beta.mjs'
import { readAssets } from '../scripts/beta-assets.mjs'

const version = '0.2.11'
const old = '0.2.10'
function setup(t) {
  const root = mkdtempSync(join(tmpdir(),'kb-workflow-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const {publicKey,privateKey} = generateKeyPairSync('ed25519')
  const key = publicKey.export({format:'pem',type:'spki'}).toString()
  const write = (name,value) => writeFileSync(join(root,name),typeof value === 'string' ? value : JSON.stringify(value))
  for (const dir of ['docs/releases','updates','build','scripts']) mkdirSync(join(root,dir),{recursive:true})
  write('docs/releases/'+version+'.txt','测试公告')
  write('package.json',{name:'kotobun',version:old})
  write('package-lock.json',{version:old,packages:{'':{version:old}}})
  write('scripts/public-files.txt',['.gitignore','docs/releases/'+version+'.txt',
    'package.json','package-lock.json','scripts/public-files.txt',''].join('\n'))
  write('.gitignore','/dist/\n/build/\n/updates/\n')
  write('updates/wrangler.jsonc',{vars:{RELEASE_REPO:'example/app'}})
  write('build/update-config.json',{publicKey:key,feed:'https://updates.example.org/windows/latest.json'})
  const git = (...args) => execFileSync('git',args,{cwd:root,stdio:'pipe',encoding:'utf8',windowsHide:true}).trim()
  git('init','-b','main')
  git('config','user.name','Release Test')
  git('config','user.email','release@example.invalid')
  git('config','commit.gpgsign','false')
  git('config','tag.gpgSign','false')
  git('add','--','.gitignore','scripts/public-files.txt','package.json','package-lock.json','docs/releases/'+version+'.txt')
  git('commit','-m','initial test sources')
  const calls = []
  const state = { state:'absent',id:12,url:'https://github.com/example/app/releases/tag/v'+version }
  const github = {
    review() { return 'a'.repeat(40) },
    inspect() { calls.push('inspect'); return {...state} },
    draft({notes,assets}) {
      calls.push('draft')
      assert.ok(notes.includes('测试公告'))
      assert.deepEqual(assets.map(a=>a.name),[file,file+'.sha256','latest.json'])
      state.state='draft'
      return {...state}
    },
    publish({id, publication}) { assert.equal(publication.base, 'a'.repeat(40)); assert.equal(id,12); calls.push('publish'); state.state='published'; return {...state} },
    verify() { assert.equal(state.state,'published'); calls.push('github'); return {...state} },
  }
  const file='KotoBun-'+version+'-win-x64.zip'
  const options = {
    root, version, github, prepare:()=>({digest:'b'.repeat(64),files:[]}), log:()=>{}, confirm:async()=>true,
    verify: async ({manifest})=>{calls.push('online');assert.equal(JSON.parse(JSON.parse(manifest).payload).version,version)},
    build: async ({notes,dryRun,destination})=>{
      calls.push('build')
      if (dryRun) return {release:{bytes:3}}
      mkdirSync(destination,{recursive:true})
      const bytes=Buffer.from('abc')
      const sha256=createHash('sha256').update(bytes).digest('hex')
      const payload=JSON.stringify({schema:1, product:'KotoBun',platform:'win-x64',version,notes,file,bytes:3,sha256})
      const signature=sign(null,Buffer.from(payload),privateKey).toString('base64')
      writeFileSync(join(destination,file),bytes)
      writeFileSync(join(destination,file+'.sha256'),sha256+'  '+file+'\n')
      writeFileSync(join(destination,'latest.json'),JSON.stringify({payload,signature}))
      return readAssets({dir:destination,version,publicKey:key,notes})
    },
  }
  return { options,calls,state,root,git,write, current:()=>JSON.parse(readFileSync(join(root,'package.json'))).version }
}

test('no ambiguous arguments or bypass of publication confirmation',()=>{
  assert.deepEqual(parseArgs([version]),{version,mode:'release'})
  assert.deepEqual(parseArgs([version,'--dry-run']),{version,mode:'dry-run'})
  for (const input of [[],['v0.2.11'],['0.02.11'],[version,'--yes'],[version,'--resume','--dry-run'],[version,old]]) {
    assert.throws(()=>parseArgs(input))
  }
})
test('rehearsal does not upload or change the project version',async t=>{
  const {options,calls,current}=setup(t)
  assert.equal((await runRelease({...options,mode:'dry-run'})).state,'rehearsed')
  assert.deepEqual(calls,['build'])
  assert.equal(current(),old)
})
test('draft-only and a negative confirmation retain the exact artifacts for resume',async t=>{
  const {options,calls,current,root}=setup(t)
  const prompt=()=>{throw Error('unexpected prompt')}
  assert.equal((await runRelease({...options,mode:'draft-only',confirm:prompt})).state,'draft')
  assert.equal((await runRelease({...options,mode:'resume',confirm:async()=>false})).state,'draft')
  assert.equal(current(),old)
  assert.ok(!calls.includes('publish'))
  await assert.rejects(runRelease(options),/resume/)
  const result=await runRelease({...options,mode:'resume'})
  assert.equal(result.state,'verified')
  assert.equal(current(),version)
  assert.equal(JSON.parse(readFileSync(join(root,'package-lock.json'))).packages[''].version,version)
  assert.ok(existsSync(join(result.archive,'latest.json')))
  assert.equal(existsSync(join(root,'dist/candidates',version)),false)
  assert.equal(calls.filter(x=>x==='build').length,1)
  assert.deepEqual(calls.slice(-3),['publish','github','online'])
  await assert.rejects(runRelease(options),/已.*发布/)
})
test('failure after publishing supports verification without republishing',async t=>{
  const {options,calls,root}=setup(t)
  await assert.rejects(runRelease({...options,verify:async()=>{throw Error('timeout')}}),/verify-only/)
  assert.ok(existsSync(join(root,'dist/releases',version,'latest.json')))
  calls.length=0
  await runRelease({...options,mode:'verify-only'})
  assert.deepEqual(calls,['inspect','github','online'])
})
test('no upload when build fails or review notes changed',async t=>{
  const {options,root,calls}=setup(t)
  await assert.rejects(runRelease({...options,build:async()=>{throw Error('test failed')}}),/test failed/)
  assert.deepEqual(calls,['inspect'])
  await runRelease({...options,mode:'draft-only'})
  writeFileSync(join(root,'docs/releases',version+'.txt'),'changed')
  await assert.rejects(runRelease({...options,mode:'resume'}),/未提交/)
  assert.ok(!calls.includes('publish'))
})

test('published clients can be verified offline of the upload workflow, without promoting their candidate',async t=>{
  const {options,state,root,calls,current}=setup(t)
  await runRelease({...options,mode:'draft-only'})
  state.state='published'
  calls.length=0
  await runRelease({...options,mode:'verify-only'})
  assert.deepEqual(calls,['inspect','github','online'])
  assert.ok(!existsSync(join(root,'dist/releases',version)))
  assert.ok(existsSync(join(root,'dist/candidates',version,'latest.json')))
  assert.equal(current(),old)
  await runRelease({...options,mode:'resume'})
  assert.equal(current(),version)
  assert.ok(existsSync(join(root,'dist/releases',version,'latest.json')))
  assert.ok(!calls.includes('publish'))
})

test('a lost publish response can be reconciled without publishing twice',async t=>{
  const {options,calls,current}=setup(t)
  const publish=options.github.publish
  options.github.publish=async request=>{publish(request);throw Error('connection lost')}
  await assert.rejects(runRelease(options),/--resume/)
  assert.equal(current(),old)
  const result=await runRelease({...options,mode:'resume'})
  assert.equal(result.state,'verified')
  assert.equal(calls.filter(x=>x==='publish').length,1)
  assert.equal(current(),version)
})

test('topic branches start clean and fast-forward main without losing the topic', t=>{
  const {root,git,write}=setup(t)
  const run=(...args)=>workflow(root,args,()=>{})
  assert.throws(()=>run('start','feature/../test'),/名称/)
  run('start','feature/word-review')
  assert.throws(()=>run('check',version),/main/)
  write('review.txt','work')
  assert.throws(()=>run('finish'),/未提交/)
  git('add','--','review.txt')
  git('commit','-m','add review')
  run('finish')
  assert.equal(git('branch','--show-current'),'main')
  assert.equal(git('rev-parse','main'),git('rev-parse','feature/word-review'))
  run('start','fix/ocr')
  git('commit','--allow-empty','-m','fix')
  git('switch','main')
  git('commit','--allow-empty','-m','parallel')
  git('switch','fix/ocr')
  assert.throws(()=>run('finish'),/分叉/)
  assert.equal(git('branch','--show-current'),'fix/ocr')
})

test('preflight blocks conflicting versions and archives before contacting GitHub', async t=>{
  const {options,git,root,calls,write}=setup(t)
  workflow(root,['check',version],()=>{})
  mkdirSync(join(root,'dist/releases',version),{recursive:true})
  await assert.rejects(runRelease(options),/归档/)
  git('tag','v'+version)
  await assert.rejects(runRelease(options),/标签/)
  write('package.json',{version:'0.3.0'})
  await assert.rejects(runRelease(options),/版本不一致/)
  assert.deepEqual(calls,[])
})

test('a draft belongs to one commit and deployment configuration', async t=>{
  const {options,git,calls,write}=setup(t)
  await runRelease({...options,mode:'draft-only'})
  write('build/feedback.json','{}')
  await assert.rejects(runRelease({...options,mode:'resume'}),/部署配置/)
  rmSync(join(options.root,'build/feedback.json'))
  git('commit','--allow-empty','-m','later changes')
  await assert.rejects(runRelease({...options,mode:'resume'}),/提交或部署配置/)
  assert.equal(calls.filter(c=>c==='draft').length,1)
  assert.ok(!calls.includes('publish'))
})

test('changing source during confirmation blocks publishing, verification stays read-only', async t=>{
  const {options,git,calls}=setup(t)
  await assert.rejects(runRelease({...options,confirm:()=>{git('switch','-c','fix/other');return true}}),/分支/)
  assert.ok(!calls.includes('publish'))
  assert.equal((await runRelease({...options,mode:'dry-run'})).state,'rehearsed')
  git('switch','main')
  await runRelease({...options,mode:'resume'})
  const final=git('rev-parse','HEAD')
  assert.equal(git('rev-parse','source/v'+version+'^{commit}'),final)
  assert.equal(git('diff','--name-only','HEAD^','HEAD'),'package-lock.json\npackage.json')
  assert.equal(git('status','--porcelain'),'')
  await runRelease({...options,mode:'resume'})
  assert.equal(git('rev-parse','HEAD'),final)
  git('switch','fix/other')
  await runRelease({...options,mode:'verify-only'})
  assert.equal(calls.filter(c=>c==='publish').length,1)
})

test('unlisted notes and an interrupted version commit cannot cause a second upload', async t=>{
  const {root,options,calls,git,write}=setup(t)
  write('scripts/public-files.txt','package.json\n')
  git('commit','-m','omit notes','--','scripts/public-files.txt')
  await assert.rejects(runRelease(options),/公告加入/)
  assert.deepEqual(calls,[])
  git('restore','--source=HEAD^','--','scripts/public-files.txt')
  git('commit','-m','list notes','--','scripts/public-files.txt')
  await runRelease({...options,mode:'draft-only'})
  const hook=join(root,'.git/hooks/pre-commit')
  git('config','core.hooksPath','.git/hooks')
  write('.git/hooks/pre-commit','#!/bin/sh\nexit 1\n')
  chmodSync(hook,0o755)
  await assert.rejects(runRelease({...options,mode:'resume'}),/归档或本地版本记录/)
  assert.equal(git('status','--porcelain'),'')
  rmSync(hook)
  await runRelease({...options,mode:'resume'})
  assert.equal(calls.filter(c=>c==='publish').length,1)
  assert.equal(calls.filter(c=>c==='build').length,1)
  assert.equal(git('rev-parse','HEAD'),git('rev-parse','source/v'+version+'^{commit}'))
})

test('a changed public snapshot stops resume before reusing the draft', async t=>{
  const {options,calls}=setup(t)
  await runRelease({...options,mode:'draft-only'})
  calls.length=0
  await assert.rejects(runRelease({...options,mode:'resume',
    prepare:()=>({digest:'c'.repeat(64),files:[]})}),/公开源码与原始候选包不符/)
  assert.deepEqual(calls,['inspect'])
})
