import assert from 'node:assert/strict'

export async function testBrowser({headless=true}={}) {
  const { chromium, firefox, webkit } = await import('playwright')
  const target = process.env.VESSEL_TEST_BROWSER ?? 'chrome'
  assert(['chrome','firefox','webkit'].includes(target), 'Use chrome, firefox or webkit for VESSEL_TEST_BROWSER')
  const browser = target === 'chrome'
    ? await chromium.launch({headless,...(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'})})
    : await (target === 'firefox' ? firefox : webkit).launch({headless})
  console.log('Testing', target, browser.version())
  return browser
}
