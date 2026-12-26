// The frequencies on which each country lets amateurs transmit FT8, up to 70 cm, for its highest
// licence class. Used by country_check.js, which warns before transmitting outside them.
//
// ranges: [from, to] in kHz. The whole signal has to be inside. A third value says what the range
//   can't be used without. Power limits, status (primary or secondary), licence classes and
//   conditions on the place or antenna are not included, nor are bands above 70 cm.
// calls: the callsigns used in the country (or only their prefix); notCalls: of these, the ones of
//   islands and territories whose rules were not looked up.
// the: the name needs "the" in a sentence.
//
// Each country's comment says which document the ranges are from. To update one, read the current
// document, and change RULES_CHECKED_ON only after checking all of them.

export const RULES_CHECKED_ON = '26 December 2026';

export const COUNTRIES = {
    // Radiocommunications (Amateur Stations) Class Licence 2023 (F2023L01648), Schedule 2, table C: legislation.gov.au/F2023L01648
    AU: {
        name: 'Australia', calls: /^(AX|V[H-N])/, notCalls: /^(AX|V[H-N])[09]/,
        ranges: [
            [1800, 1875], [3500, 3700], [3776, 3800], [7000, 7300], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 54000], [144000, 148000],
            [430000, 450000],
        ],
    },
    // General User Radio Licence for Amateur Radio Operators Notice 2025: gazette.govt.nz/notice/id/2025-go3272
    NZ: {
        name: 'New Zealand', calls: /^Z[KLM]/, notCalls: /^(ZK3|Z[KLM]([789]|5(?!0)))/,
        ranges: [
            [1800, 1950], [3500, 3900], [5351.5, 5366.5], [7000, 7300], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 54000], [144000, 148000],
            [430000, 440000],
        ],
    },
    // Ofcom amateur licence, Schedule 1, table C, as printed in the RSGB's Full exam booklet EX309 (February 2026). The permits are from rsgb.org
    GB: {
        name: 'UK', the: true, calls: /^([GM]|2[A-Z])/, notCalls: /^[GM2][DHJPTU]/,
        ranges: [
            [1810, 2000], [3500, 3800], [5258.5, 5264], [5276, 5284], [5288.5, 5292], [5298, 5307], [5313, 5323],
            [5333, 5338], [5354, 5358], [5362, 5374.5], [5378, 5382], [5395, 5401.5], [5403.5, 5406.5],
            [7000, 7200], [10100, 10150], [14000, 14350], [18068, 18168], [21000, 21450], [24890, 24990],
            [28000, 29700], [50000, 52000], [70000, 70500], [70500, 71500, 'a permit (NoV)'], [144000, 146000],
            [146000, 147000, 'a permit (NoV)'], [430000, 440000],
        ],
    },
    // ComReg 09/45R6, Amateur Station Licence Guidelines, annex 1 (May 2023): comreg.ie. FT8 can't use the older 60 m spot frequencies or 10.100 to 10.130 MHz
    IE: {
        name: 'Ireland', calls: /^E[IJ]/,
        ranges: [
            [1810, 2000], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10130, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [69900, 70500],
            [144000, 146000], [430000, 440000],
        ],
    },
    // 47 CFR 97.301, 97.303 and 97.305 (data emissions), ITU Region 2: law.cornell.edu/cfr/text/47/part-97
    US: {
        name: 'USA', the: true, calls: /^(A[A-L]|[KNW])/, notCalls: /^([KNW]H[0-589]|AH[0-589]|[AKNW]H7K|[KNW]P[15]|KL9K|NLD|KG4[A-Z]{2}$)/,
        ranges: [
            [1800, 2000], [3500, 3600], [5330.6, 5333.4], [5346.6, 5349.4], [5351.5, 5366.5], [5371.6, 5374.4],
            [5403.6, 5406.4], [7000, 7125], [10100, 10150], [14000, 14150], [18068, 18110], [21000, 21200],
            [24890, 24930], [28000, 28300], [50100, 54000], [144100, 148000], [222000, 225000], [420000, 450000],
        ],
    },
    // ISED RBR-4, Standards for the Operation of Radio Stations in the Amateur Radio Service
    CA: {
        name: 'Canada', calls: /^(V[A-GOXY]|C[F-KYZ]|X[J-O])/, notCalls: /^CY[09]/,
        ranges: [
            [1800, 2000], [3500, 4000], [5330.6, 5333.4], [5346.6, 5349.4], [5351.5, 5366.5], [5371.6, 5374.4],
            [5403.6, 5406.4], [7000, 7300], [10100, 10150], [14000, 14350], [18068, 18168], [21000, 21450],
            [24890, 24990], [28000, 29700], [50000, 54000], [144000, 148000], [219000, 220000], [222000, 225000],
            [430000, 450000],
        ],
    },
    // Dz.U. 2026 poz. 1482 (national frequency table, 5 November 2026) and poz. 406: eli.gov.pl
    PL: {
        name: 'Poland', calls: /^(3Z|HF|S[N-R])/,
        ranges: [
            [1810, 2000], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [70000, 70300],
            [144000, 146000], [430000, 440000],
        ],
    },
    // PTSFS 2025:1, chapter 3: pts.se
    SE: {
        name: 'Sweden', calls: /^([78]S|S[A-M])/,
        ranges: [
            [1810, 2000], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [144000, 146000],
            [432000, 438000],
        ],
    },
    // Frequenznutzungsverordnung 2013, annex 4 (BGBl. II 61/2023): ris.bka.gv.at. 52 to 54 MHz is left out: it is only for research projects
    AT: {
        name: 'Austria', calls: /^OE/,
        ranges: [
            [1810, 2000], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [144000, 146000],
            [430000, 439100],
        ],
    },
    // BIPT Council Decision of 24 May 2019, class A: bipt.be/consumers/radioamateurs
    BE: {
        name: 'Belgium', calls: /^O[N-T]/,
        ranges: [
            [1810, 2000], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [69945, 69955],
            [70112.5, 70412.5], [144000, 146000], [430000, 440000],
        ],
    },
    // National Radio Frequency Plan 2026 (Gazette 55046) and Radio Frequency Spectrum Regulations 2015, annexure I: gov.za. 60 m is only in the plan
    ZA: {
        name: 'South Africa', calls: /^(Z[R-U]|H5|S[48]|V9)/, notCalls: /^Z[R-U][78]/,
        ranges: [
            [1810, 2000], [3500, 3800], [5350, 5450], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 54000], [70000, 70300],
            [144000, 146000], [430000, 440000],
        ],
    },
    // Amateurfunkverordnung, annex 1 (as amended on 27 May 2024): gesetze-im-internet.de/afuv_2005. The permission for 4 m ended on 31 December 2025
    DE: {
        name: 'Germany', calls: /^(D[A-R]|Y[2-9])/,
        ranges: [
            [1810, 2000], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [144000, 146000],
            [430000, 440000],
        ],
    },
    // Arcep decision 2012-1241 with the table of 2019-1412, for metropolitan France: arcep.fr. The overseas territories have other ranges
    FR: {
        name: 'France', calls: /^(F(\d|$)|H[WXY]|T[HKMPQV])/,
        ranges: [
            [1810, 1850], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [144000, 146000],
            [430000, 440000],
        ],
    },
    // Piano nazionale di ripartizione delle frequenze (31 August 2022): mimit.gov.it. The experiments on 1810 to 1830 kHz and 4 m are left out: they end on 31 December 2026
    IT: {
        name: 'Italy', calls: /^I/,
        ranges: [
            [1830, 1850], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [144000, 145800],
            [430000, 434000], [435000, 438000],
        ],
    },
    // CNAF 2026 (Orden TDF/732/2026) and Orden IET/1311/2013: boe.es. 1850 to 2000 kHz is left out: it is only for contests
    ES: {
        name: 'Spain', calls: /^(E[A-H]|A[MNO])/,
        ranges: [
            [1810, 1850], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [70150, 70250],
            [144000, 146000], [430000, 440000],
        ],
    },
    // Regeling gebruik van frequentieruimte met meldingsplicht 2015, annex 1 (20 June 2024): wetten.overheid.nl/BWBR0036375
    NL: {
        name: 'Netherlands', the: true, calls: /^P[A-I]/,
        ranges: [
            [1810, 1880], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [70000, 70500],
            [144000, 146000], [430000, 440000],
        ],
    },
    // Ordinance VVNF (SR 784.102.11), versions of 1 January 2026 and, for 4 m, 1 January 2027: fedlex.admin.ch
    CH: {
        name: 'Switzerland', calls: /^H[BE]/, notCalls: /^H[BE]0/,
        ranges: [
            [1810, 2000], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [70000, 70500],
            [144000, 146000], [430000, 440000],
        ],
    },
    // Ministry of Internal Affairs and Communications, notices 80 of 2023 (as amended on 17 July 2025) and 126 of 2009: tele.soumu.go.jp. FT8 isn't allowed in the parts for signals wider than 3 kHz, satellites and repeaters
    JP: {
        name: 'Japan', calls: /^(J[AE-S]|7[J-N]|8[J-N])/,
        ranges: [
            [1830, 1875], [1907.5, 1912.5], [3530, 3580], [3599, 3612], [3662, 3687], [3702, 3716], [3745, 3770],
            [3791, 3805], [7030, 7200], [10120, 10150], [14070, 14350], [18080, 18168], [21070, 21450],
            [24900, 24990], [28070, 29300], [29510, 29700], [50000, 54000], [144020, 144700], [145650, 145800],
            [430100, 431400], [438000, 439000],
        ],
    },
    // Central Radio Management Service notice 2026-1, annex 8 (16 October 2026): law.go.kr
    KR: {
        name: 'South Korea', calls: /^(6[K-N]|D[7-9ST]|HL)/,
        ranges: [
            [1800, 1825], [3500, 3550], [3790, 3800], [7000, 7200], [10100, 10150], [14000, 14350],
            [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700], [50000, 54000], [144000, 146000],
            [430000, 440000],
        ],
    },
    // Regulation 17/2018, annex II: jdih.komdigi.go.id. The parts for CW, beacons and FM only are left out
    ID: {
        name: 'Indonesia', calls: /^([78][A-I]|P[K-O]|Y[B-H])/,
        ranges: [
            [1835, 2000], [3560, 3650], [3700, 3900], [5351.5, 5366.5], [7030, 7200], [10116, 10150],
            [14070, 14099], [14101, 14350], [18095, 18109], [18111, 18168], [21070, 21149], [21151, 21450],
            [24890, 24929], [24931, 24990], [28070, 28199], [28320, 29300], [50100, 50350], [50500, 51110],
            [144025, 145000], [431000, 432000], [432025, 432500],
        ],
    },
    // Anatel, Ato 926/2024: informacoes.anatel.gov.br. The parts for CW, voice, beacons, satellites and repeaters only are left out
    BR: {
        name: 'Brazil', calls: /^(P[P-Y]|Z[V-Z])/, notCalls: /^(P[P-Y]|Z[V-Z])0/,
        ranges: [
            [1800, 1810], [1839, 1843], [1850, 2000], [3570, 4000], [5351.5, 5366.5], [7040, 7300],
            [10130, 10150], [14070, 14099], [14101, 14350], [18095, 18109], [18111, 18168], [21070, 21149],
            [21151, 21450], [24915, 24929], [24931, 24990], [28070, 28190], [28225, 29520], [50125, 51000],
            [52000, 54000], [144110, 144180], [144360, 144600], [144900, 145200], [145500, 145790],
            [220000, 222050], [222060, 222100], [223520, 223850], [430000, 432000], [432025, 432100],
            [432400, 434000], [438000, 439000],
        ],
    },
};
