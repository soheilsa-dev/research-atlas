// Every country, and which of them a text is about: its name, a short name or its adjective appears in the text.
const CODES = `AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BR IO BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ
DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI FR GF PF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY
MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA SS ES
LK SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV UG UA AE GB US UY UZ VU VE VN VG VI WF EH YE ZM ZW XK`.split(/\s+/);

// Other names people write. A language that is also spoken elsewhere (English) is left out on purpose.
const ALSO = `AF Afghan;AL Albanian;DZ Algerian;AO Angolan;AR Argentine,Argentinian;AM Armenian;AU Australian;AT Austrian;AZ Azerbaijani;BH Bahraini;BD Bangladeshi;BY Belarusian;BE Belgian;BJ Beninese;BO Bolivian;BA Bosnia,Bosnian;BW Botswanan
BR Brazilian;BG Bulgarian;BF Burkinabe;BI Burundian;CV Cape Verde;KH Cambodian;CM Cameroonian;CA Canadian,British Columbia,Ontario,Quebec;TD Chadian;CL Chilean;CN Chinese;CO Colombian;CG Republic of the Congo,Congo;CD Democratic Republic of the Congo,Democratic Republic of Congo,DR Congo,DRC;CR Costa Rican;CI Ivory Coast,Cote d'Ivoire,Côte d'Ivoire,Ivorian
HR Croatian;CU Cuban;CY Cypriot;CZ Czech Republic,Czech;DK Danish;DO Dominican;EC Ecuadorian;EG Egyptian;SV Salvadoran;ER Eritrean;EE Estonian;SZ Swaziland,Eswatini;ET Ethiopian;FJ Fijian;FI Finnish;FR French;GA Gabonese;GM Gambian,The Gambia;GE Georgian;DE German;GH Ghanaian;GR Greek;GT Guatemalan
HT Haitian;HN Honduran;HK Hong Kong;HU Hungarian;IS Icelandic;IN Indian;ID Indonesian;IR Iranian;IQ Iraqi;IE Irish,Republic of Ireland;IL Israeli;IT Italian;JM Jamaican;JP Japanese;JO Jordanian;KZ Kazakh,Kazakhstani;KE Kenyan;KP North Korean;KR Korea,Korean,South Korean,Republic of Korea;KW Kuwaiti;KG Kyrgyz;LA Lao PDR,Lao;LV Latvian;LB Lebanese
LS Basotho;LR Liberian;LY Libyan;LT Lithuanian;LU Luxembourgish;MO Macau,Macao;MG Malagasy;MW Malawian;MY Malaysian;MV Maldivian;ML Malian;MT Maltese;MR Mauritanian;MU Mauritian;MX Mexican;MD Moldovan;MN Mongolian;ME Montenegrin;MA Moroccan;MZ Mozambican;MM Myanmar,Burma,Burmese;NA Namibian;NP Nepali,Nepalese
NL The Netherlands,Holland,Dutch;NZ Maori,Māori,Aotearoa;NI Nicaraguan;NG Nigerian;MK North Macedonia,Macedonian,Macedonia;NO Norwegian;OM Omani;PK Pakistani;PS Palestine,Palestinian,West Bank,Gaza;PA Panamanian;PY Paraguayan;PE Peruvian;PH Filipino,Philippine;PL Polish;PT Portuguese;PR Puerto Rican;QA Qatari
RO Romanian;RU Russian Federation,Russian;RW Rwandan;SA Saudi;SN Senegalese;RS Serbian;SL Sierra Leonean;SG Singaporean;SK Slovak,Slovak Republic;SI Slovenian,Slovene;SO Somali;ZA South African;SS South Sudanese;ES Spanish;LK Sri Lankan;SD Sudanese;SE Swedish;CH Swiss;SY Syrian;TW Taiwanese,Chinese Taipei;TJ Tajik
TZ Tanzanian;TH Thai;TL East Timor,Timor-Leste;TN Tunisian;TR Turkey,Turkish,Türkiye;TM Turkmen;UG Ugandan;UA Ukrainian;AE UAE,Emirati;GB UK,U.K.,Great Britain,Britain,British,England,Scotland,Scottish,Wales,Welsh,Northern Ireland;US USA,U.S.,U.S.A.,US,United States of America,American;UY Uruguayan;UZ Uzbek
VE Venezuelan;VN Vietnamese,Viet Nam;YE Yemeni;ZM Zambian;ZW Zimbabwean;XK Kosovan;FM Federated States of Micronesia`;

// Longer names that contain a country's name but mean something else ('' = no country)
const NOT = { '': ['Latin American', 'South American', 'North American', 'Central American', 'Latin America', 'South America', 'North America', 'Indian Ocean', 'Guinea pig', 'Guinea pigs', 'Guinea worm', 'Turkey vulture', 'German shepherd', 'New Britain', 'Sudan red', 'French Polynesian'],
  US: ['New Mexico', 'New Jersey', 'American Indian', 'American Indians', 'Atlanta, Georgia', 'Georgia State', 'New England'], AU: ['New South Wales'] };

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = code => { try { return regionNames.of(code); } catch { return code; } };

const also = new Map(ALSO.split(/[;\n]/).map(row => [row.slice(0, 2), row.slice(3).split(',')]));
const simple = name => name.replace(/ \(.*\)$/, '').replace(/ SAR China$/, '').replace(/&/g, 'and').replace(/^St\. /, 'Saint ');
const namesOf = code => [...new Set([simple(countryName(code)), countryName(code), ...(also.get(code) || [])])];
export const COUNTRIES = CODES.map(code => ({ code, name: simple(countryName(code)), words: namesOf(code) }));

const meaning = new Map(Object.entries(NOT).flatMap(([code, terms]) => terms.map(t => [t, code])));
for (const { code, words } of COUNTRIES) for (const w of words) {
  if (!meaning.has(w)) meaning.set(w, code);
  if (w.length > 4 && !meaning.has(w.toUpperCase())) meaning.set(w.toUpperCase(), code); // titles in capitals
}
const escaped = [...meaning.keys()].sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const ANY = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'gu'); // case matters: "US" is not "us", "Turkey" is not "turkey"

/** The country codes a text names, e.g. "vaping among Romanian students" -> ['RO']. */
export const countriesIn = text => [...new Set((text.match(ANY) || []).map(w => meaning.get(w)).filter(Boolean))];
