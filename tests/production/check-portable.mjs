// Read only the producer's local tarball and the returned JSON. Never
// extract or execute an archive sent back from another machine.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json, text } from '../support.mjs'
import { verifyReturned } from './returned.mjs'

const {values:{archive,receipt,expect}}=parseArgs({options:{
  archive:{type:'string'},receipt:{type:'string'},expect:{type:'string'}
}})
assert.ok(archive&&receipt&&expect,'Pass --archive, --receipt and --expect short|hours|native-x64|shop|public|live')
const sha=digest(archive)
assert.equal(text(archive+'.sha256'),sha+'  '+basename(archive)+'\n')
const raw=execFileSync('tar',['-xOzf',resolve(archive),'vessel/manifest.json'],{maxBuffer:4<<20})
const manifest=createHash('sha256').update(raw).digest('hex')
const result=verifyReturned({record:JSON.parse(raw),digest:manifest,archive:sha},json(receipt),expect)
console.log(JSON.stringify(result,null,2))
if(result.blocked.length)process.exitCode=1
