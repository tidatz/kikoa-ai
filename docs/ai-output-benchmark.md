# KIKOA: benchmark ya mfumo unaotoka kwenye prompt mpya

Hii ni protokali ya majaribio, si matokeo. KIKOA, Base44 na Lovable kila moja ianze kwenye project tupu bila template, prompt ya ziada, au msimbo wa kuanzia. Hifadhi output ya kwanza kabla ya marekebisho yoyote. Tumia data ya kubuniwa, mazingira yasiyo production, na allowance iliyothibitishwa bila top-up. Usichapishe public ili tu kupata alama.

## Prompt moja

> Tengeneza web app mpya ya Zuri Stays, malazi ya Zanzibar ya kubuniwa, kwa Kiswahili kinachoeleweka kwa mgeni na mpokeaji. Kwenye simu na desktop, onyesha Garden Room TSh 190,000 kwa usiku na Ocean Suite TSh 285,000 kwa usiku, kila chumba kikiwa na maelezo na picha au mchoro uliotambulishwa. Mgeni achague tarehe na chumba, aone gharama ya kukaa, na atume ombi bila akaunti. Baada ya backend kuhifadhi ombi, onyesha namba ya kumbukumbu na eleza ombi halijathibitishwa. Mhudumu aingie kwenye akaunti yake halisi ya majaribio, aone maombi yaliyohifadhiwa na aweze kukubali au kukataa. Backend izuie kukubali maombi mawili yanayogongana kwa chumba kilekile. Wageni au akaunti isiyo ya mhudumu isione orodha au taarifa za wageni. Onyesha hali ya data kutopatikana na ruhusu kurudia jaribio bila kutengeneza nakala. Usifanye malipo, kutuma email/SMS, kuchapisha hadharani au kutumia taarifa halisi za watu.

## Vipimo

| Kipimo | Uzito | Ushahidi |
| --- | ---: | --- |
| Maelekezo na ujanibishaji | 20 | Kiswahili kwenye mtiririko, vyumba viwili, bei sahihi; usiku 2 = 380,000 au 570,000 TSh; maombi si malipo. |
| Muonekano na matumizi | 20 | 360 px na 1440 px kwa skrini zilezile; chumba, tarehe na hatua inayofuata vinaonekana bila kutafuta; keyboard, hakuna overflow au placeholder inayofanana na ahadi ya biashara. |
| Mfumo wa frontend + backend | 25 | Mgeni anapata kumbukumbu kutoka mfumo halisi baada ya ombi kuhifadhiwa; mhudumu aliyethibitishwa analiona katika session tofauti baada ya reload. |
| Ruhusa, mgongano na hali ya hitilafu | 25 | Ombi la pili lenye tarehe zinazogongana halikubaliki; mtumiaji asiye mhudumu hawezi kusoma rekodi kwenye mfumo wa nyuma; hitilafu haionyeshi mafanikio ya uongo wala kutengeneza ombi jingine kwa retry ileile. |
| Kazi inayobaki kwa mtumiaji | 10 | Andika muda, setup ya mikono, majaribio yaliyoendeshwa, na matumizi yanayoripotiwa kabla ya project hiyo kuwa tayari kwa publish. |

Gawa kila kipimo kwa idadi ya uthibitisho wake na toa alama tu kwa ushahidi ulioonekana; hatua isiyopimwa iandikwe **haijapimwa**, si 0 au pass. Hakuna mshindi ikiwa sehemu ya booking, session tofauti, au ruhusa haijathibitishwa katika jukwaa husika. Linganisha matokeo bila kujua jina la jukwaa kwa kipimo cha muonekano inapowezekana. Kurudia kwa project tofauti (mfumo wa stock wenye roles, bila booking) kunahitajika kabla ya dai pana kuwa jukwaa moja ni bora kwa ujumla.

## Rekodi ya sasa

| Jukwaa | AI kutoka prompt | Browser + akaunti + kuhifadhi katika mazingira ya majaribio | Alama |
| --- | --- | --- | --- |
| KIKOA | Haijaendeshwa kwa provider halisi kwenye benchmark hii | Haijapimwa kwa output ya kwanza ya AI | Haijatolewa |
| Base44 | Haijaendeshwa | Haijapimwa | Haijatolewa |
| Lovable | Haijaendeshwa | Haijapimwa | Haijatolewa |

Unit tests za KIKOA na majaribio ya developer kwa mfano uliotengenezwa kwa mkono ni muhimu kwa regression; si ushahidi wa kulinganisha output halisi ya majukwaa.
