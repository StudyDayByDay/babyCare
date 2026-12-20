const fs = require('fs')
const https = require('https')
const path = require('path')
const { Resvg } = require('/tmp/resvg-tool/node_modules/@resvg/resvg-js')

const OUT = path.join(__dirname, '../miniprogram/images/icons')

// [文件名, Material Symbols 名, 颜色, 是否实心]
const TAB = [
  ['today', 'calendar_today', '#7A665D', false],
  ['today-on', 'calendar_today', '#C94A26', true],
  ['record', 'edit_note', '#7A665D', false],
  ['record-on', 'edit_note', '#C94A26', true],
  ['stats', 'bar_chart', '#7A665D', false],
  ['stats-on', 'bar_chart', '#C94A26', true],
  ['mine', 'person', '#7A665D', false],
  ['mine-on', 'person', '#C94A26', true]
]

// 分类图标：彩色版放浅底，白色版（-w）放深色块。颜色与 app.wxss 的 --c-*-deep 一致。
const CATEGORY = [
  ['feed', 'water_bottle', '#2F7FC4'],
  ['diaper', 'baby_changing_station', '#B9770E'],
  ['sleep', 'bedtime', '#6E5BD8'],
  ['care', 'clean_hands', '#D04A76'],
  ['temp', 'thermometer', '#D23F3F'],
  ['jaundice', 'water_drop', '#A87A12'],
  ['bath', 'bathtub', '#14868A'],
  ['weight', 'monitor_weight', '#24914F'],
  ['length', 'straighten', '#24914F'],
  ['meal', 'rice_bowl', '#7E8A2E'],
  ['mile', 'star', '#A87A12'],
  ['note', 'sticky_note_2', '#8A6A4C'],
  ['med', 'medication', '#C2650F'],
  ['growth', 'height', '#24914F'],
  ['vaccine', 'vaccines', '#4566CC'],
  ['family', 'family_restroom', '#8C5FA0'],
  ['export', 'download', '#7A6E66'],
  ['baby', 'child_care', '#C94A26'],
  ['stool', 'gastroenterology', '#B9770E'],
  ['noise', 'graphic_eq', '#6E5BD8']
]

function fetchText(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(res.statusCode + ' ' + url))
        res.resume()
        return
      }
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    }).on('error', reject)
  })
}

function render(raw, color, file) {
  const svg = raw.replace('<svg ', '<svg fill="' + color + '" ')
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: 128 },
    background: 'rgba(0,0,0,0)'
  }).render().asPng()
  fs.writeFileSync(path.join(OUT, file + '.png'), png)
}

function symbolUrl(symbol, filled) {
  return 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsrounded/' +
    symbol + '/' + (filled ? 'fill1' : 'default') + '/48px.svg'
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  for (const [name, symbol, color, filled] of TAB) {
    render(await fetchText(symbolUrl(symbol, filled)), color, name)
    console.log(name)
  }
  for (const [name, symbol, color] of CATEGORY) {
    const raw = await fetchText(symbolUrl(symbol, true))
    render(raw, color, name)
    render(raw, '#FFFFFF', name + '-w')
    console.log(name)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
