// The page chrome shared by the landing page (/) and the app (/app/): the wordmark, the floating header, the blue footer and
// the back-to-top button. Both pages' HTML holds {{shared:...}} placeholders; the Vite plugin fills them from here, so the
// two pages are built from one source and cannot drift.
export const WORD = "M65,0V724.543H249.8V461.065H257.3Q284.8,490.3 318.1,507.4Q351.5,524.5 388.4,532Q425.3,539.5 461.9,539.5Q538.6,539.5 589.7,515.2Q640.8,490.8 666.7,441.7Q692.5,392.5 692.5,318.4V0H507.7V292.761Q507.7,319.7 500.1,340.5Q492.5,361.3 478,374.7Q463.5,388.2 442.3,395Q421,401.8 393.2,401.8Q353.6,401.8 321,385.7Q288.5,369.6 269.1,341.1Q249.8,312.7 249.8,275.1V0ZM1153.6,-12Q1045.6,-12 965.6,17.2Q885.5,46.5 841.5,107.7Q797.4,169 797.4,263.5Q797.4,356.1 840.7,417.6Q884.1,479.1 962.5,509.3Q1041,539.5 1145.8,539.5Q1255.7,539.5 1333.5,509.9Q1411.2,480.2 1452.1,420.3Q1493,360.5 1493,269.9V227.37H990.8Q993.2,184.9 1013.2,157.8Q1033.2,130.8 1069.8,118.3Q1106.4,105.9 1156.5,105.9Q1182.8,105.9 1208.2,111.4Q1233.5,117 1253.8,127.2Q1274.2,137.5 1286.7,152.1Q1299.3,166.7 1300.7,185.3H1490.7Q1490.7,139.8 1465.8,103.2Q1441,66.7 1395.8,41Q1350.6,15.3 1288.8,1.6Q1227,-12 1153.6,-12ZM991.3,324.8H1295.9Q1295.9,347.3 1285.4,365Q1274.9,382.8 1255.5,395.4Q1236.2,408.1 1209.8,414.9Q1183.4,421.7 1152.2,421.7Q1105,421.7 1070.7,409.7Q1036.3,397.8 1016.3,375.8Q996.3,353.7 991.3,324.8ZM1657.5,0V402.066H1545.7V527.543H1657.5V556.153Q1657.5,618 1682.2,657.8Q1707,697.5 1752.6,716.8Q1798.2,736.1 1859.5,736.1Q1881.2,736.1 1906.7,733.8Q1932.3,731.5 1956.9,727.8Q1981.5,724 2000.8,718.5V610.609H1935Q1882.5,610.6 1862.4,598.4Q1842.3,586.2 1842.3,555.8V527.543H2000.8V402.066H1842.3V0ZM2345.8,-12Q2280.2,-12 2235.5,2.9Q2190.8,17.8 2168.1,54.8Q2145.3,91.7 2145.3,157.8V402.066H2042.2V527.543H2152.1L2188.8,684.8H2330.1V527.543H2477.4V402.066H2330.1V191.738Q2330.1,153.7 2346,133.6Q2362,113.5 2411.7,113.5H2477.4V6.08691Q2463.4,1.1 2438.9,-3.2Q2414.5,-7.5 2389.2,-9.7Q2363.9,-12 2345.8,-12Z"
export const BEAM = "<polygon class=\"acc\" points=\"2042,528 2477,528 2997,492 2997,366 2477,402 2042,402\"/>"
// a tight box around the letters and the beam: nothing of the mark can sit outside it
export const VB = '60 -740 2945 755'
const VBW = 2945
const VBH = 755

const logo = (cls, h) => `<svg class="logo ${cls}" width="${(h * VBW / VBH).toFixed(1)}" height="${h}" viewBox="${VB}" role="img" aria-label="heft"><use href="#wm"/></svg>`
const arrow = '<span class="arr" aria-hidden="true">&rarr;</span>'

// A link whose target starts with '/' goes to another page (the current page's own link is marked aria-current="page");
// any other is a section of this page, with the scroll spy.
const RESEARCH = ['/research/', 'Research']
const DOCS = ['/docs/', 'Docs']
const anchor = ([id, t], i, current) =>
  id.startsWith('/')
    ? `<a href="${id}"${id === current ? ' aria-current="page"' : ''} style="--i:${i}">${t}</a>`
    : `<a href="#${id}" data-spy="${id}" style="--i:${i}">${t}</a>`

const NAV = {
  landing: {
    links: [['stats', 'The numbers'], ['how', 'How it works'], ['faq', 'FAQ'], ['enter', 'Take it apart'], RESEARCH, DOCS],
    many: false,
    current: '',
    cta: ['/app/', 'Enter the app'],
    foot: ['/app/', 'Enter the app'],
    prefix: '',
  },
  app: {
    // the section index in the page (rail and strip) is how you reach the sections; the header only links the other pages
    links: [['/app/', 'App'], RESEARCH, DOCS],
    many: false,
    current: '/app/',
    cta: ['#verify', 'Run the checks'],
    foot: ['#verify', 'Run the checks'],
    prefix: '/',
  },
  research: {
    links: [['/', 'Home'], ['/app/', 'App'], RESEARCH, DOCS],
    many: false,
    current: '/research/',
    cta: ['/app/', 'Open the app'],
    foot: ['/app/', 'Open the explorer'],
    prefix: '/',
  },
  notfound: {
    links: [['/', 'Home'], ['/app/', 'App'], RESEARCH, DOCS],
    many: false,
    current: '',
    cta: ['/app/', 'Enter the app'],
    foot: ['/app/', 'Enter the app'],
    prefix: '/',
  },
  docs: {
    links: [['/', 'Home'], ['/app/', 'App'], RESEARCH, DOCS],
    many: false,
    current: '/docs/',
    cta: ['/app/', 'Open the app'],
    foot: ['/app/', 'Open the explorer'],
    prefix: '/',
  },
}

export function renderChrome(html, page, facts) {
  const n = NAV[page]
  const header = `<header class="site-header" id="site-header" data-state="full"${n.many ? ' data-links="many"' : ''}>
      <div class="pill">
        <a class="brand" href="/" aria-label="heft, home">${logo('', 24)}</a>
        <div class="pill-nav-wrap"><nav class="pill-nav" aria-label="Sections">${n.links.map((l, i) => anchor(l, i, n.current)).join('')}</nav></div>
        <div class="pill-end">
          <button type="button" class="menu-btn" id="menu-btn" aria-expanded="false" aria-controls="menu" aria-label="Menu"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path d="M3 6h12M3 12h12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
          <a class="btn primary pill-cta" href="${n.cta[0]}">${n.cta[1]} ${arrow}</a>
        </div>
      </div>
      <div class="menu" id="menu" data-open="false">${n.links.map((l) => anchor(l, 0, n.current).replace(' style="--i:0"', '')).join('')}</div>
    </header>`
  const p = n.prefix
  const footer = `<footer class="site-footer">
      <div class="foot-top">
        <div class="foot-cta">
          <h2 class="foot-h">Check it, then take it apart.</h2>
          <p class="foot-p">The explorer shows what moved CMC100 and CMC20 on any day and traces each listed constituent&rsquo;s inputs to the archived responses. Nothing here asks you to take our word for it.</p>
          <a class="btn primary foot-btn" href="${n.foot[0]}">${n.foot[1]} ${arrow}</a>
        </div>
        <nav class="foot-cols" aria-label="Footer">
          <div><h3>Product</h3><ul><li><a href="/app/">Explorer</a></li><li><a href="/research/">Research</a></li><li><a href="/docs/">Docs</a></li><li><a href="/app/#verify">Verify</a></li><li><a href="/app/#unseen">The unseen test</a></li></ul></div>
          <div><h3>Learn</h3><ul><li><a href="${p}#how">How it works</a></li><li><a href="${p}#faq">FAQ</a></li><li><a href="${p}#enter">Take it apart</a></li></ul></div>
          <div><h3>Build</h3><ul><li><a href="https://github.com/midasbal/Heft" rel="noopener">GitHub repository</a></li><li><a href="https://github.com/midasbal/Heft#check-it-one-command-no-api-key" rel="noopener">heft verify, in the README</a></li><li><a href="https://github.com/midasbal/Heft#reproduce-the-dataset-from-nothing" rel="noopener">Reproduce the data</a></li></ul></div>
          <div><h3>Data</h3><ul><li><a href="/app/#rebuild">CMC100 and CMC20</a></li><li>Data to ${facts['data.label']}</li><li><a href="https://coinmarketcap.com/" rel="noopener">CoinMarketCap</a></li></ul></div>
        </nav>
      </div>
      <p class="foot-fine">2026 Heft. Independent project. Not affiliated with CoinMarketCap. Data provided by CoinMarketCap. Built for the Build with CMC hackathon.</p>
      <div class="foot-mark" aria-hidden="true"><svg class="logo" viewBox="${VB}" focusable="false"><use href="#wm"/></svg></div>
    </footer>`
  const defs = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs><g id="wm" transform="scale(1,-1)"><path d="${WORD}" fill="currentColor"/>${BEAM}</g></defs></svg>`
  const totop = '<button type="button" class="to-top" id="to-top" aria-label="Back to top" data-show="false"><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M10 16V5M5 9.5 10 4.5l5 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>'
  return html.replace('{{shared:defs}}', defs).replace('{{shared:header}}', header).replace('{{shared:footer}}', footer).replace('{{shared:totop}}', totop)
}
