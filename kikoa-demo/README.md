# KIKOA AI · Frontend ya majaribio

Toleo tofauti la frontend. Hakuna AI generation, login, database, checkout, au data inayotumwa na template hizi. Je, unajaribu? Usijaze taarifa halisi kwenye demo.

## Jinsi KIKOA inavyofanya kazi

1. **Anza na wazo.** Bonyeza **Start Building** ili kufungua chat. Eleza unachotaka kwa lugha yako au anza kutoka kwenye template.
2. **Jaribu template.** Fungua tovuti ya mfano, bonyeza menyu au vitufe, na hakiki mwonekano wa simu au kompyuta. Preview ni kurasa zinazofanya kazi, si picha tu.
3. **Boresha kupitia chat.** Eleza mabadiliko kwa maneno ya kawaida. Toleo hili linaonyesha mtiririko huo bila kutengeneza code mpya.
4. **Unganisha huduma.** Katika toleo kamili, hatua hii ndiyo itaunganisha akaunti, data, fomu na malipo inapohitajika.
5. **Hakiki, kisha chapisha.** Pima vitufe, viungo na data kwenye toleo la majaribio kabla ya kuchapisha kwenye domain rasmi.

Prompt moja inatosha kuanza, si kumaliza kila kitu.

## Kuijenga na kujaribu

Hakuna dependencies. Tumia `npm run build` kutengeneza `dist/`, kisha serve dir yenye `python3 -m http.server --directory dist 4173`. Vercel Root Directory: `kikoa-demo`, Framework: Other, Output: `dist`.

## Mipaka ya uhamisho

Frontend hii haichukui nafasi ya Netlify Identity, Netlify Database, server/functions/worker, cron, hosting ya miradi, wala Snippe. Kabla ya kubadili domain, hamisha schema/data na akaunti kwa mpango uliokubaliwa, lazimisha RLS, rekebisha redirects na jobs, na pima staging (login, build, preview, publish na malipo ya majaribio). Usinakili credentials kwenye repo au frontend. Weka Netlify hadi staging na mpango wa kurudi nyuma vithibitishwe.
