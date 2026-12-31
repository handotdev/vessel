// Headers and first chunk reach the client before it cancels the request.
export async function GET(request: Request) {
  const mode=new URL(request.url).searchParams.get("case")
  if (mode==="transfer") {
    return new Response(new Uint8Array(1024*1024).fill(81),{headers:{"Cache-Control":"no-store"}})
  }
  if (mode==="busy") {
    // Model a slow upstream during a burst. Longer than the connection
    // setup window, shorter than either request deadline.
    await new Promise<void>(resolve=>setTimeout(resolve,1300))
    return new Response("complete",{headers:{"Cache-Control":"no-store"}})
  }
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("ready\n"))
      const done = setTimeout(() => controller.close(), 3000)
      request.signal.addEventListener("abort", () => {
        clearTimeout(done)
        console.log("trial cancellation observed")
      }, {once: true})
    }
  })
  return new Response(body, { headers: {"Content-Type":"text/plain", "Cache-Control":"no-store"} })
}
