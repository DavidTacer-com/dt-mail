# Povezava Clauda (ali druge AI aplikacije) z DT Mail

Stanje: **Built** (TASK-042-1 … 042-4) — deluje, ko je izdaja s TASK-042 na produkciji. Claude pošto bere, išče,
pripravlja osnutke in (če to dovolite) bere in shrani podpis.

## Kaj aplikacija dobi
- Branje pošte, map in nabiralnikov **vašega** računa (vseh vaših nabiralnikov).
- Pripravljanje osnutkov (če to dovolite): pojavijo se v Osnutkih, pošljete jih vi. Spreminja ali briše lahko le osnutke,
  ki jih je naredil sam.
- Podpis (če to dovolite): Claude ga lahko oblikuje in shrani za izbrani nabiralnik; DT Mail ga očisti (brez skript,
  slogov, slik po http). Osnutki, ki jih pripravi Claude, ga dobijo kot v urejevalniku.
- Nikoli ne pošilja, ne briše in ne premika pošte.

Primer: „Naredi mi podpis z imenom, nazivom in povezavo na dtmail.davidtacer.com ter ga shrani za moj glavni nabiralnik.“
Claude vam ga pred shranjevanjem pokaže; ker zahteva dovoljenje „brala in shranjevala vaš podpis“, ga ob povezavi pustite
obkljukanega.
- Pošta, ki jo Claude prebere, gre k ponudniku aplikacije (Anthropic), ker ste ga povezali vi.

## Claude (claude.ai, namizna in mobilna aplikacija)
1. V DT Mail odprite **Nastavitve → Povezane aplikacije** in kopirajte **Naslov za povezavo (MCP)**
   (`https://dtmail.davidtacer.com/api/mcp`).
2. V Claudu: **Settings → Connectors → Add custom connector**. Ime npr. „DT Mail“, URL prilepite. Brez Client ID/secret.
3. Kliknite **Connect**. Odpre se stran DT Mail: če niste prijavljeni, se prijavite.
4. Na strani soglasja preverite, da je pod „Po odločitvi se vrnete na“ **claude.ai**. Izberite, kaj dovolite, in kliknite
   **Dovoli** („Zavrni“ je privzeti gumb).
5. V pogovoru vklopite konektor DT Mail in vprašajte npr. „Kaj mi je ta teden pisal Oliver?“.

## Claude Code
```
claude mcp add --transport http dtmail https://dtmail.davidtacer.com/api/mcp
```
Nato v Claude Code `/mcp` → dtmail → Authenticate. Brskalnik odpre stran soglasja DT Mail; ker se Claude Code vrne na
vaš računalnik (`localhost`), stran pokaže opozorilo — dovolite le, če ste ga pravkar zagnali sami.

## Preklic
**Nastavitve → Povezane aplikacije → Prekliči dostop.** Aplikacija izgubi dostop takoj (ob naslednji zahtevi). Dostop
po 180 dneh poteče sam; potem ga aplikacija zahteva znova.
