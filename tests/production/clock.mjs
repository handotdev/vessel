// Read the two clocks in the same scheduling slice. A descheduled process
// between calls must not turn two different instants into a clock offset.
// Never adjust either reading to agree with the other clock.
export const now=()=>Number(process.hrtime.bigint())/1e6

export function stamp(tick=now,wall=Date.now){
  for(let i=0;i<8;i++){
    const first=tick()
    const time=wall()
    const last=tick()
    if(last>=first&&last-first<=1)return {at:last,wall:time,span:last-first}
  }
  throw new Error('Cannot sample both clocks within one millisecond')
}

export function checkElapsed(elapsedMs,wallMs,details,tolerance=Math.max(50,elapsedMs*.0001)){
  const difference=wallMs-elapsedMs
  if(!(Number.isFinite(elapsedMs)&&elapsedMs>0&&Math.abs(difference)<tolerance)){
    throw new Error('Wall and monotonic clock disagree '+JSON.stringify({
      elapsedMs,wallMs,difference,tolerance,...details
    }))
  }
}

// Builds and recovery have a fixed 50 ms limit even on a slow host. Save
// both original end points so the offline gate can reconstruct the times.
export function shortInterval(first,last,details){
  const {at:begin,wall:started}=first
  const {at:end,wall:finished}=last
  const elapsedMs=Math.round((end-begin)*1000)/1000,wallMs=finished-started
  const start=new Date(started).toISOString(),finish=new Date(finished).toISOString()
  const samplingMs=[first.span,last.span]
  checkElapsed(elapsedMs,wallMs,{start,finish,begin,end,samplingMs,...details},50)
  return {start,finish,begin,end,elapsedMs,wallMs,samplingMs}
}
