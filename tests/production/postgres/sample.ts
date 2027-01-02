// Added to the two test pool modules only for the optional retention drill.
// Observe the renderer's JS heap separately from process-tree RSS.
if (process.env.TRIAL_COUNT_ACTIONS) {
  const samples: { at:number, heapUsed:number, heapTotal:number, external:number, rss:number,
    submissions:number, connections:number, queued:number }[] = []
  const tick = setInterval(() => {
    const { heapUsed, heapTotal, external, rss } = process.memoryUsage()
    samples.push({ at:Date.now(), heapUsed, heapTotal, external, rss,
      submissions, connections:pool.totalCount, queued:pool.waitingCount })
  }, 2000)
  tick.unref()
  onShutdown(() => {
    clearInterval(tick)
    writeFileSync(replica + ".memory", JSON.stringify(samples))
  })
}
