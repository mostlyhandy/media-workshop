import type { MenuLook } from '../src/shared/types/menuContract';

// The artwork is shared by the designer, preview and DVD export.
// Only the accent and shade are user-dependent.
export function template(look: MenuLook) {
  const accent = '@accent';
  let art = '';
  if (look === 'Alpine') {
    art =
      `<defs><linearGradient id="wash" x2="100%" y2="15%"><stop stop-color="#fff8e4" stop-opacity=".98"/><stop offset=".4" stop-color="#fff3d3" stop-opacity=".82"/><stop offset="1" stop-color="#ffe6bd" stop-opacity=".05"/></linearGradient></defs>
    <rect width="720" height="480" fill="url(#wash)"/>
    <g transform="translate(69 39) scale(.46 .55)"><path d="M2 32 22 9l7 7L40 2l17 19 6-5 11 16H2ZM22 9l-3 14 10-7M40 2l-2 18 8-5 11 6M12 32l24-10-4 7 16-6" fill="none" stroke="#292620" stroke-width="2.3"/>
    <g transform="translate(92 6) skewX(-24)"><path fill="#af2c13" d="M0 0h17v23H0Z"/><path fill="${accent}" d="M21 0h17v23H21Z"/><path fill="#ffb815" d="M42 0h17v23H42Z"/></g></g>` +
      ['#ffb91b', accent, '#aa2918']
        .map(
          (fill, i) =>
            `<path d="M-10 ${294 + i * 24} C 231 ${303 + i * 24} 300 ${455 + i * 23} 523 ${515 + i * 27}" stroke="${fill}" stroke-width="21" fill="none"/>`,
        )
        .join('');
  } else if (look === 'First edition') {
    art = `<path fill="#fff0d5" d="M0 0H327${Array.from({ length: 48 }, (_, i) => ' L' + (322 + Math.round(6 * Math.sin(i * 43))) + ' ' + (i + 1) * 10).join('')}H0Z"/><path fill="${accent}" d="M0 0H21V480H0Z"/><path stroke="#412c20" stroke-width="1.5" d="M55 67H266M55 283H266"/><path fill="#412c20" d="M55 48l5-8 5 8-5 8ZM76 48l5-8 5 8-5 8ZM97 48l5-8 5 8-5 8Z"/>`;
  } else if (look === 'Afterglow') {
    art = `<defs><linearGradient id="dusk" x2="0" y2="100%"><stop stop-color="#ff914f" stop-opacity=".27"/><stop offset="1" stop-color="#210e21" stop-opacity=".91"/></linearGradient></defs><rect width="720" height="480" fill="url(#dusk)"/><path d="M283 275H345M375 275H437M360 264V286M352 275H368" stroke="${accent}" stroke-width="2"/>`;
  } else if (look === 'Silver screen') {
    art = `<rect width="720" height="480" opacity=".53"/><path d="M293 128H427M293 254H427" stroke="${accent}" stroke-width="2"/><path d="M0 0H720V30H0ZM0 450H720V480H0Z"/>`;
  } else if (look === 'Keepsake') {
    art = '<rect width="720" height="480" fill="#24170f" opacity=".8"/>';
  }
  return art || cinemaArt(look, accent) || collectionArt(look, accent);
}

const repeat = (count: number, draw: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => draw(i)).join('');

// Shapes are baked once at build time. The openings in the film and sleeve
// are transparent so the author's photograph or moving picture shows through.
function cinemaArt(look: MenuLook, accent: string) {
  switch (look) {
    case 'Rushes':
      return `<defs><linearGradient id="stock" x2="0" y2="1">
        <stop stop-color="#3b1509" stop-opacity=".13"/><stop offset=".85" stop-color="#140e0b" stop-opacity=".95"/>
        </linearGradient></defs>
        <rect width="720" height="480" fill="url(#stock)"/>
        <path fill="#191310" d="M0 0h720v34H0zM0 446h720v34H0z"/>
        <g fill="#fff1cc">${repeat(18, i => `<rect x="${10 + 40 * i}" y="8" width="20" height="17" rx="4"/><rect x="${10 + 40 * i}" y="455" width="20" height="17" rx="4"/>`)}</g>
        <path d="M35 94V56h32M653 56h32v38M35 385v38h32M653 423h32v-38" stroke="${accent}" stroke-width="3" fill="none"/>
        <circle cx="58" cy="79" r="7" fill="${accent}"/>`;
    case 'Side A':
      return `<path fill="#251e1a" fill-rule="evenodd" d="M0 0h720v480H0zM684 225a138 165 0 1 0-276 0 138 165 0 1 0 276 0"/>
        <g fill="none" stroke="#fce6bd">${repeat(34, i => `<ellipse cx="546" cy="225" rx="${145 + i * 4}" ry="${174 + i * 4.8}" opacity="${i % 6 === 0 ? .26 : .095}"/>`)}</g>
        <ellipse cx="546" cy="225" rx="140" ry="168" fill="none" stroke="${accent}" stroke-width="6"/>
        <path d="M0 0h309v480H0z" fill="${accent}"/>
        <path d="M0 0h309v480H0z" fill="#170e0a" opacity=".18"/>
        <path fill="#251e1a" d="M43 58h81v6H43zM43 71h81v6H43zM43 84h81v6H43z"/>
        <circle cx="151" cy="74" r="13" stroke="#251e1a" stroke-width="6" fill="none"/>`;
    case 'Palace':
      return `<rect width="720" height="480" fill="#2b111e" opacity=".78"/>
        <g fill="none" stroke="${accent}" stroke-width="2">
        ${repeat(3, i => `<path transform="translate(${i * 5} ${i * 6}) scale(${1 - i / 72} ${1 - i / 40})" d="M22 78h24V50h22V24H652v26h22v28h24v324h-24v28h-22v26H68v-26H46v-28H22z"/>`)}
        <path d="M116 133H315l45-57 45 57h199M126 144h197l37-46 37 46h197M214 286H336l24 23 24-23H506"/>
        <path fill="${accent}" d="M349 133l11-16 11 16-11 15zM353 286l7-9 7 9-7 9z"/></g>`;
    case 'Pacific':
      return `<path fill="#63152e" opacity=".51" d="M0 0h720v480H0z"/>
        <g fill="${accent}">
        <path d="M271 147a89 106 0 0 1 178 0Z"/>
        ${repeat(4, i => `<rect x="${272 + i * 4}" y="${152 + i * 11}" width="${176 - i * 8}" height="${8 - i * 1.5}"/>`)}
        </g>
        <path d="M0 99L36 104 67 152 120 142 231 204 336 242 494 203 597 133 640 156 720 89V480H0Z" fill="#4b2036" opacity=".78"/>
        <path d="M0 200L72 229 174 287 302 322 423 296 562 285 644 201 720 170V480H0Z" fill="#24182d"/>
        <path stroke="${accent}" stroke-width="3" fill="none" d="M0 328Q160 419 350 450T720 402M0 340Q160 431 350 462T720 414M0 352Q160 443 350 474T720 426"/>`;
    case 'Air mail':
      return `<path fill="#183a32" opacity=".64" d="M0 0h720v480H0z"/>
        <path d="M12 12h696v456H12Z" fill="none" stroke="#ffedcd" stroke-width="24"/>
        <path d="M12 12h696v456H12Z" fill="none" stroke="${accent}" stroke-width="16" stroke-dasharray="19 19"/>
        <g transform="translate(593 103) rotate(-14)" stroke="#ffedcd" fill="none" stroke-width="2.5">
        <circle r="47"/><circle r="39"/><path d="M-22-4L26-19 7 23-2 6ZM-2 6L26-19"/>
        ${repeat(4, i => `<path d="M-155 ${i * 9 - 17}q25-12 54 0t54 0"/>`)}
        </g>`;
    default:
      return '';
  }
}

function wash(ink: string, start: number, end: number, horizontal = false) {
  return `<defs><linearGradient id="veil" x2="${horizontal ? 1 : 0}" y2="${horizontal ? 0 : 1}">
    <stop stop-color="${ink}" stop-opacity="${start}"/>
    <stop offset="1" stop-color="${ink}" stop-opacity="${end}"/></linearGradient></defs>
    <rect width="720" height="480" fill="url(#veil)"/>`;
}

function mirror(art: string) {
  return art + `<g transform="translate(720 0) scale(-1 1)">${art}</g>`;
}

function collectionArt(look: MenuLook, accent: string) {
  switch (look) {
    case 'Vellum': {
      const sprig = `<path d="M0 0Q35-23 39-83" stroke="${accent}" stroke-width="2" fill="none"/>
        <path fill="#709074" d="M11-9Q11-35-3-36Q-5-12 11-9M28-34Q29-61 16-64Q13-45 28-34M37-61Q52-74 40-96Q28-77 37-61"/>
        <path fill="#a4b898" d="M18-18Q37-15 50-34Q29-35 18-18M34-45Q58-49 59-66Q44-63 34-45"/>`;
      return `<path fill="#fcf6e8" fill-rule="evenodd" d="M0 0H720V480H0ZM347 460V218a175 198 0 0 1 350 0V460Z"/>
        <path d="M337 469V218a185 209 0 0 1 370 0V469Z" fill="none" stroke="${accent}" stroke-width="2"/>
        <g transform="translate(173 113)">${sprig}<g transform="scale(-1 1)">${sprig}</g>
        <g fill="none" stroke="${accent}" stroke-width="3"><ellipse cx="-8" cy="-33" rx="14" ry="18"/><ellipse cx="8" cy="-33" rx="14" ry="18"/></g></g>
        <g transform="translate(314 485) rotate(26)">${sprig}</g>`;
    }
    case 'Champagne':
      return wash('#340f27', .28, .94) + `<g fill="${accent}">
        ${repeat(44, i => `<circle cx="${(i * 173) % 720}" cy="${(i * i * 11) % 138}" r="${2 + i % 6}" opacity="${i % 3 ? .4 : .86}"/>`)}
        ${mirror(`<g transform="translate(72 99)">
          ${repeat(16, i => `<path transform="rotate(${i * 22.5})" d="M-2 18L0 ${i % 2 ? 45 : 73} 2 18Z"/>`)}
          <path d="M0-19Q1-2 13 0Q1 2 0 19Q-1 2-13 0Q-1-2 0-19"/></g>`)}
        <path d="M237 298h103v2H237zM380 298h103v2H380zM360 282l4 12 10 5-10 5-4 12-4-12-10-5 10-5z"/></g>`;
    case 'Storybook':
      return wash('#fff6d7', .78, .49) + `<path d="M0 8Q360 138 720 8" stroke="#775237" stroke-width="3" fill="none"/>
        ${repeat(15, i => {
          const x = 24 + i * 48;
          const y = 73 - 65 * ((x - 360) / 360) ** 2;
          return `<path transform="translate(${x} ${y.toFixed(2)}) rotate(${(7 - i) * 2.8})" fill="${[accent, '#358d87', '#efb638', '#527796'][i % 4]}" d="M-20 0H20L0 44Z"/>`;
        })}
        <path fill="#81ab84" d="M0 380Q101 333 287 411T720 375V480H0Z"/>
        <path fill="#397970" d="M0 445Q148 405 317 439Q568 337 720 405V480H0Z"/>
        ${repeat(3, i => `<g transform="translate(${58 + i * 62} ${365 + i % 2 * 12})">
          <path fill="#fff2cb" d="M0 0h47v55H0z"/><path fill="${i === 1 ? '#f1b03c' : accent}" d="M-7 0l30-32L54 0Z"/>
          <path fill="#254956" d="M9 55V27h13v28ZM30 9h10v11H30Z"/></g>`)}
        <path fill="#1b4850" d="M542 408l26-80 26 80zM588 396l31-109 31 109zM638 404l23-73 23 73Z"/>`;
    case 'Album':
      return `<path fill="#e8c694" fill-rule="evenodd" d="M0 0h720v480H0ZM38 60L318 31L343 401L62 431Z"/>
        <g transform="translate(30 52) rotate(-6)">
          <path fill="#fff9e8" fill-rule="evenodd" d="M0 0h299v414H0ZM12 12h275v355H12Z"/>
          <path d="M87-18h115v39H87ZM90 394h120v38H90Z" fill="#d1b076" opacity=".83"/></g>
        <path fill="#fcf1d5" d="M368 0H720V480H368Z"/>
        <path d="M374 0v480M382 0v480" stroke="#cdb181" stroke-width="2"/>
        ${repeat(8, i => `<g transform="translate(353 ${31 + 59 * i})"><circle cx="40" r="9" fill="#57372d"/><path d="M0 0h42" stroke="#8b6344" stroke-width="8" stroke-linecap="round"/></g>`)}
        <path fill="${accent}" d="M520 68c0-21 22-23 27-6 10-20 30-12 28 6-2 12-15 24-28 37-6-10-27-23-27-37Z"/>`;
    case 'Atlas':
      return wash('#082e30', .99, .16, true) + `<g stroke="#b6e2c6" fill="none" opacity=".32" stroke-width="1.5">
        ${repeat(12, i => `<path transform="translate(${-12 * i} ${9 * i})" d="M-4 247C130 154 70 85 184 53S301 55 337-18M172 482C232 369 360 457 407 357S370 254 492 155"/>`)}</g>
        <g transform="translate(188 75)" fill="none" stroke="${accent}" stroke-width="2">
          <circle r="33"/><circle r="28"/><path d="M0-44V44M-42 0h84"/>
          <path transform="rotate(27)" fill="${accent}" d="M0-33L-8 6 0 1 8 6ZM-8 6L0 33 8 6 0 11Z"/></g>
        <g fill="none" stroke="${accent}" stroke-width="4"><path d="M404 485C417 354 648 384 568 293S401 217 589 121" stroke-dasharray="8 9"/>
        <circle cx="600" cy="113" r="12"/></g>`;
    case 'Riviera':
      return `<path d="M0 210Q160 160 375 228T720 184V480H0Z" fill="#5ab7b3" opacity=".85"/>
        <path d="M0 211Q220 276 401 217T720 233V480H0Z" fill="#116777"/>
        <path d="M0 212Q220 277 401 218T720 234" fill="none" stroke="#ffefd1" stroke-width="6"/>
        <path fill="#104761" d="M0 391Q196 319 412 395T720 362V480H0Z"/>
        <g fill="${accent}" transform="translate(597 106)"><circle r="44"/>
        ${repeat(18, i => `<path transform="rotate(${i * 20})" d="M-3 53H3L0 ${i % 2 ? 75 : 90}Z"/>`)}</g>
        <path d="M70 199l26-50v50ZM101 199v-77l37 77ZM68 205h73l-9 10H79Z" fill="#fffadf"/>`;
    case 'Nocturne':
      return wash('#100610', .71, .96) + `<path fill="#08060a" d="M0 0h720v50H0zM0 430h720v50H0z"/>
        <path fill="${accent}" d="M42 115H678V119H42ZM42 292H678V296H42ZM42 115h23v23H42ZM655 273h23v23h-23Z"/>
        <path fill="${accent}" opacity=".22" d="M0 0H149L0 480ZM720 0V480H571Z"/>`;
    case 'Iris':
      return `<defs><radialGradient id="halo" gradientUnits="userSpaceOnUse" cx="360" cy="112" r="208" gradientTransform="translate(0 -22) scale(1 1.2)">
        <stop offset="0" stop-color="#162748" stop-opacity=".08"/>
        <stop offset=".44" stop-color="#233968" stop-opacity=".35"/>
        <stop offset=".47" stop-color="${accent}" stop-opacity=".82"/>
        <stop offset=".51" stop-color="#1d376b" stop-opacity=".78"/>
        <stop offset=".77" stop-color="#0a1129" stop-opacity=".94"/>
        <stop offset="1" stop-color="#050817"/></radialGradient></defs>
        <rect width="720" height="480" fill="url(#halo)"/>
        <g fill="${accent}">${repeat(48, i => `<circle cx="${(i * 197) % 720}" cy="${(i * i * 7) % 222}" r="${i % 6 ? 1 : 2}"/>`)}</g>`;
    case 'Headliner':
      return wash('#190935', .59, .95) + `<defs><linearGradient id="beam" x2="0" y2="1">
        <stop stop-color="${accent}" stop-opacity=".97"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/>
        </linearGradient></defs>
        ${mirror(`<path fill="url(#beam)" d="M50 0H86L352 340H172ZM190 0H216L95 423H0Z"/>
          <path fill="#77ffe3" opacity=".34" d="M295 0H312L0 341V246ZM61 0H68L428 180Z"/>
          <path fill="#fff9dc" d="M28 0H118L105 18H42ZM167 0H234L228 18H175Z"/>`)}
        <g fill="${accent}">${repeat(72, i => {
          const h = Math.round(9 + 17 * (1 + Math.sin(i * 1.28)) + 30 * Math.sin(i / 4) ** 4);
          return `<rect x="${i * 10}" y="${480 - h}" width="6" height="${h}"/>`;
        })}</g>`;
    case 'Recital':
      return wash('#210c19', .3, .89) + `<defs><linearGradient id="velvet">
        <stop stop-color="#33071b"/><stop offset=".64" stop-color="#941c37"/><stop offset="1" stop-color="#4c041d"/></linearGradient></defs>
        ${mirror(`<path fill="#530f1d" d="M0 0H237Q184 216 70 292Q99 369 128 480H0Z"/>
          ${repeat(5, i => `<path fill="url(#velvet)" transform="translate(${i * 10} 0) scale(${1 + i * .43} 1)" d="M0 0H72Q45 184 12 292Q21 360 32 480H0Q20 368 3 292Q38 110 0 0"/>`)}
          <path fill="${accent}" d="M0 265L80 277L72 301H0Z"/>
          <path d="M236 0Q187 215 74 290M74 290Q106 337 80 376" stroke="${accent}" stroke-width="4" fill="none"/>`)}
        <path fill="${accent}" d="M269 148H349L360 133L371 148H451V151H371L360 166L349 151H269Z"/>`;
    case 'Velocity':
      return wash('#091126', .06, .99) + `<path fill="#091126" opacity=".68" d="M0 200L720 116V296L0 380Z"/>
        <path fill="${accent}" d="M0 0H322L157 62H0ZM0 72H120L0 117ZM720 323V480H416ZM0 179L534 145L0 194Z"/>
        <g transform="translate(581 442) skewX(-28) rotate(-19)" fill="#091126">
        ${repeat(4, i => repeat(5, j => `<rect x="${j * 42 + (i % 2) * 21}" y="${i * 21}" width="21" height="21"/>`))}</g>`;
    case 'Varsity':
      return `<path fill="#162844" d="M300 0H720V480H375Z"/>
        <path d="M307 0L382 480M700 0V480" fill="none" stroke="${accent}" stroke-width="16"/>
        <path d="M325 0L400 480M684 0V480" fill="none" stroke="#fff6da" stroke-width="3" stroke-dasharray="7 5"/>
        <path d="M489 36h102v44q-7 33-51 45-44-12-51-45Z" fill="${accent}" stroke="#fff6da" stroke-width="4"/>
        <path fill="#fff6da" d="M540 43l8 20 20 1-16 15 6 21-18-12-19 12 6-21-16-15 21-1Z"/>
        <path d="M410 272H670M410 279H670" stroke="${accent}" stroke-width="3"/>`;
    case 'Field notes':
      return `<path fill="#f5f1e4" d="M0 226H720V480H0Z"/>
        <path fill="${accent}" d="M56 198h36v48H56ZM56 337h113v4H56Z"/>
        <path d="M169 339H666M56 442H666" stroke="#283530" stroke-width="2"/>
        <g stroke="#283530" stroke-width="2">${repeat(11, i => `<path d="M${544 + i * 12} 339v${i % 5 ? 6 : 12}"/>`)}</g>`;
    case 'Dispatch':
      return wash('#141512', .98, .09, true) + `<path fill="${accent}" d="M49 64H190V82H49ZM202 64H221V82H202ZM23 0H30V480H23Z"/>
        <g stroke="#fffbe9" fill="none" stroke-width="2">
          <path d="M48 267H341M48 274H341M426 126V75H463M623 75H660V126M426 344V395H463M623 395H660V344"/>
          <path d="M536 235h14M543 227v16"/></g>
        <path fill="${accent}" d="M629 361H650V384H629Z"/>`;
    case 'Tracking':
      return wash('#0c0a42', .53, .86) + `<path d="M0 0H720V480H0Z" fill="#01021f" opacity=".13"/>
        <path d="${repeat(80, i => `M0 ${i * 6}H720`)}" fill="none" stroke="#cfd8ff" stroke-width="2" opacity=".12"/>
        <path fill="#fff" d="M55 60L80 76L55 92ZM95 64h31v5H95ZM95 75h54v5H95Z"/>
        <path fill="${accent}" d="M0 277H318V281H0ZM608 137H720V141H608ZM397 430H720V438H397Z"/>
        <path fill="#ff2877" d="M208 283H492V286H208ZM372 441H710V444H372Z"/>
        ${['#eeeeee', '#ffe72c', accent, '#7ffa3b', '#e750ff', '#f42d26', '#2e38e0'].map((fill, i) =>
          `<rect x="${511 + i * 22}" y="57" width="22" height="33" fill="${fill}"/>`).join('')}`;
    case 'Rewind':
      return `<path fill="#f9ebce" d="M0 0H345V480H0Z"/>
        <path fill="#292328" d="M0 0H345V27H0ZM0 434H345V480H0Z"/>
        ${['#397a95', '#69a273', '#f5bc3d', accent, '#af263e'].map((fill, i) =>
          `<path transform="translate(0 ${14 * i})" fill="${fill}" d="M0 22L345 50V64L0 36Z"/>`).join('')}
        <path fill="#f9ebce" d="M84 442L63 455L84 468ZM105 442L84 455L105 468Z"/>
        ${repeat(12, i => `<path d="M${190 + i * 8} 443v25" stroke="#f9ebce" stroke-width="${i % 3 ? 2 : 5}"/>`)}`;
    case 'Quiet':
      return wash('#fbfbf6', .93, .52) + `<path d="M324 271H396" stroke="${accent}" stroke-width="4"/>`;
    case 'Obsidian':
      return wash('#0b0a0a', .52, .97) + `<ellipse cx="360" cy="142" rx="6" ry="7" fill="${accent}"/>`;
    default:
      return '';
  }
}
