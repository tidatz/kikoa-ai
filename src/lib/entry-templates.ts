export const ENTRY_TEMPLATES = [
  { id: "soko", name: "Soko Studio", kind: "Online store", category: "Websites", type: "ecommerce_website",
    idea: "Nijengee duka la mtandaoni la samani lenye makundi ya bidhaa, picha, bei kwa TZS, kichujio, kikapu na nafasi ya kuunganisha malipo." },
  { id: "flowdesk", name: "Flowdesk", kind: "Sales CRM", category: "Apps", type: "crm_system",
    idea: "Nijengee mfumo wa CRM wenye orodha ya wateja na kampuni, hatua za mauzo, ufuatiliaji wa mawasiliano na dashibodi ya mauzo." },
  { id: "zuri", name: "Zuri Stays", kind: "Booking website", category: "Websites", type: "booking_system",
    idea: "Nijengee tovuti ya hoteli yangu Zanzibar yenye picha za vyumba, bei kwa usiku na sehemu ya kuweka tarehe za kuwasili na kuondoka." },
  { id: "stockroom", name: "Stockroom", kind: "Inventory app", category: "Apps", type: "inventory_system",
    idea: "Nijengee mfumo wa kusimamia stoo wenye bidhaa, SKU, kuingiza na kutoa bidhaa, arifa za bidhaa zinapopungua na ripoti za thamani ya stoo." },
  { id: "relay", name: "Relay", kind: "Workflow automation", category: "Apps", type: "dashboard",
    idea: "Nijengee mfumo wa automation wenye trigger na hatua zinazoweza kupangwa, hali ya kila workflow, ratiba na kumbukumbu za utekelezaji." },
  { id: "payline", name: "Payline", kind: "Payment gateway UI", category: "Apps", type: "dashboard",
    idea: "Nijengee mfumo wa malipo wenye checkout, taarifa za miamala, risiti na dashboard. Malipo ya kweli yaunganishwe kupitia mtoa huduma aliyeidhinishwa baada ya kuweka mipangilio salama." },
  { id: "baraza", name: "Baraza", kind: "Community feed & private chat · Supabase", category: "Apps", type: "dashboard",
    idea: "Mtandao wa kijamii wenye akaunti, machapisho kwa wanachama na uwezo wa kutumiana ujumbe binafsi." },
] as const;
export type EntryTemplate = typeof ENTRY_TEMPLATES[number];
