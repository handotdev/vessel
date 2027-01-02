import { statfsSync } from 'node:fs'

// Optional guard for local rehearsals. Probe only at stage boundaries. A
// low-space stop is an ordinary failed run, never an eligible clock restart.
export function checkTestSpace(directory, stage, env=process.env, read=statfsSync) {
  const value = env.VESSEL_TEST_MIN_FREE_MIB
  if (value === undefined) return
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error('Set VESSEL_TEST_MIN_FREE_MIB to a positive whole number or leave it unset.')
  const minimumMiB = Number(value)
  const {bavail,bsize} = read(directory,{bigint:true})
  const availableMiB = Number(bavail * bsize / 1048576n)
  if (availableMiB < minimumMiB) {
    const message = `Stopped at ${stage}. Test volume has ${availableMiB} MiB available, below the requested ${minimumMiB} MiB. Preserve the evidence and start a new run with more space.`
    throw Object.assign(Error(message),{code:'ERR_VESSEL_TEST_SPACE',availableMiB,minimumMiB})
  }
}
