# TASK-024: nadzor strežnika in testna obnova (navodila za Davida)

Ta navodila so namenoma v slovenščini (za Ownerja); vse drugo v repozitoriju ostaja v angleščini.
Pred delom na strežniku velja `docs/SERVER.md` v celoti. Claude na strežniku ne zažene ničesar: ti zaženeš bloke
in mu prilepiš izpis.

Skupni čas: približno 1 ura. Koraki 1, 6 in 7 ne potrebujejo strežnika (1 in 6 sta v brskalniku).

## Kaj že obstaja

| Kaj | Stanje |
|---|---|
| Nočna varnostna kopija | `/opt/dt-mail/backup.sh` ob 03:15 (root crontab), `pg_dump` v `/opt/dt-mail/backups/`, hrani 14 dni. Samo na istem strežniku (ena plast; pravila zahtevajo dve). |
| Obnova | Ukaz v `docs/SERVER.md` §B.5 **prepiše produkcijsko bazo**. Preizkušen samo lokalno, na strežniku še nikoli. |
| Health | `https://dtmail.davidtacer.com/api/v1/health` (api + baza, 503 ko baza ne dela) in `/healthz` (web). Worker (sinhronizacija) ni viden od zunaj. |
| Opozorila | Nobenih: nihče ne izve, če stran pade, če sinhronizacija stoji ali če nočna kopija ne uspe. |
| Rollback | Mehanizem obstaja (*Deploy prod* s starim SHA), vaja še ni bila narejena. |
| Vault ključ | Kopija v tvojem upravitelju gesel (2026-11-27). Ni še preverjeno, da kopija ustreza datoteki na strežniku. Postopek rotacije je v `docs/technical/vault.md`. |

## Kaj pripravi Claude (koda, po tem testu)

1. Metrika zamika sinhronizacije: worker vsako minuto zapiše "srčni utrip", `/api/v1/health` pa vrne napako, če je
   star več kot nekaj minut. Tako zunanji nadzor iz koraka 1 ujame tudi ustavljen worker, brez nove nastavitve.
2. `backup.sh` po uspešni kopiji pokliče "ping" URL (Healthchecks.io); če pinga ni, dobiš e-pošto. Plus rotacija
   `backup.log`. Za to boš moral enkrat znova namestiti skripto (blok B.4.2 v `docs/SERVER.md`).
3. Zapis rezultatov tega testa v `docs/SERVER.md` §B.2 in `docs/tasks/TASK-024.feedback.md`.

## Varnostna pravila za ta test

- Obnova gre **samo** v začasni vsebnik `dt-mail-restore-drill`. Ta nima omrežja (`--network none`), zato ne more
  doseči produkcijske baze ali česarkoli drugega. Po testu se izbriše skupaj s svojimi podatki.
- Ukaza "Restore" iz `docs/SERVER.md` §B.5 v tem testu **ne uporabljaj**: ta prepiše produkcijo.
- Produkcijsko bazo (`dt-mail-postgres-1`) test samo bere, in to v načinu "read only": tudi napačen ukaz tam ne
  more ničesar spremeniti (Postgres zavrne vsak zapis).
- Nobenega `down`, `prune`, `-v` na projektu `dt-mail`, nič v `/opt/rendera` ali `/opt/twenty`.
- Vsak blok se začne s preverjanjem strežnika in na napačnem strežniku ne naredi ničesar.

---

## Korak 1: Zunanji nadzor (brskalnik, 10 min)

Predlog: UptimeRobot (brezplačni paket, preverjanje na 5 minut; preveri njihove pogoje za poslovno rabo).
Katerakoli podobna storitev deluje enako.

1. Ustvari račun na https://uptimerobot.com in v *Alert contacts* dodaj svojo e-pošto (in mobilno aplikacijo, če
   želiš obvestila na telefon).
2. *New monitor* → tip **Keyword**:
   - URL: `https://dtmail.davidtacer.com/api/v1/health`
   - Keyword: `"status":"ok"` (z narekovaji), opozori, ko keyword **ne obstaja**
   - Ime: `dt-mail api`, interval 5 min
3. *New monitor* → tip **HTTP(s)**:
   - URL: `https://dtmail.davidtacer.com/healthz`
   - Ime: `dt-mail web`, interval 5 min

**Preverjanje:** oba monitorja čez nekaj minut kažeta *Up*. Da vidiš, da opozorilo res pride: dodaj začasni tretji
Keyword monitor na isti api URL s keywordom `"status":"xx"`. V 5–10 minutah mora priti e-pošta "down". Nato ta
začasni monitor izbriši. Produkcije se nič ne dotakne.

## Korak 2: Pregled pred testom (strežnik, samo branje)

`ssh root@178.105.246.70`, nato:

```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  cat /opt/dt-mail/DEPLOYED_SHA /opt/dt-mail/PREVIOUS_SHA
  ls -lh /opt/dt-mail/backups/ | tail -n 5
  tail -n 3 /opt/dt-mail/backups/backup.log
  df -h /; free -h
  docker exec dt-mail-postgres-1 psql -U dtmail -d dtmail -Atc "select pg_size_pretty(pg_database_size('dtmail'))"
  docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -c "dt-mail-api:$(cat /opt/dt-mail/DEPLOYED_SHA)"
  docker ps -a --filter name=dt-mail-restore-drill --format '{{.Names}}' | wc -l
else echo "WRONG SERVER — STOP"; fi
```

**Preverjanje (vse mora držati, sicer ustavi in pošlji izpis Claudu):**
- `DEPLOYED_SHA` se začne z `9e1aad6`, `PREVIOUS_SHA` z `20ba7f6`.
- Najnovejša `dtmail-….dump` je od danes ali včeraj, `backup.log` zadnja vrstica pravi `backup ok`.
- Disk `/` ima prostora vsaj za 3× velikost baze; `free -h` kaže vsaj **1.5 Gi** v stolpcu *available*.
- Zadnji dve številki: `1` (slika api je na strežniku) in `0` (ni ostankov prejšnjega testa).

## Korak 3: Test obnove (strežnik, 5–15 min)

Ta blok ustvari samo vsebnik `dt-mail-restore-drill`, vanj obnovi najnovejšo nočno kopijo, primerja števila vrstic
s produkcijo (samo branje), preveri, da se shranjena gesla nabiralnikov odklenejo z vault ključem s strežnika, in
vsebnik na koncu izbriše.

```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  D=dt-mail-restore-drill
  DUMP=$(ls -1t /opt/dt-mail/backups/dtmail-*.dump | head -n 1)
  echo "dump: $DUMP ($(du -h "$DUMP" | cut -f1))"
  T0=$(date +%s)
  docker run -d --name "$D" --network none --memory 1g --label dt-mail.restore-drill=1 \
    -e POSTGRES_USER=dtmail -e POSTGRES_DB=dtmail -e POSTGRES_PASSWORD=drill postgres:17-alpine >/dev/null
  for i in $(seq 60); do docker exec "$D" pg_isready -q -h 127.0.0.1 -U dtmail -d dtmail && break; sleep 1; done
  docker exec -i "$D" pg_restore -U dtmail -d dtmail --no-owner --exit-on-error < "$DUMP"; echo "pg_restore exit=$?"
  SQL="select 'migrations', count(*)::text from kysely_migration
   union all select 'last migration', max(name) from kysely_migration
   union all select 'users', count(*)::text from users
   union all select 'mailboxes', count(*)::text from mailboxes
   union all select 'credentials', count(*)::text from credentials
   union all select 'folders', count(*)::text from folders
   union all select 'threads', count(*)::text from threads
   union all select 'messages', count(*)::text from messages
   union all select 'message_bodies', count(*)::text from message_bodies"
  echo "--- DRILL (restored copy)"; docker exec "$D" psql -U dtmail -d dtmail -At -F ' | ' -c "$SQL"
  echo "--- PROD (read only)"; docker exec -e PGOPTIONS='-c default_transaction_read_only=on' dt-mail-postgres-1 psql -U dtmail -d dtmail -At -F ' | ' -c "$SQL"
  docker run --rm --network "container:$D" -v /opt/dt-mail/secrets:/run/dt-secrets:ro \
    -e PGHOST=127.0.0.1 -e PGUSER=dtmail -e PGPASSWORD=drill -e PGDATABASE=dtmail \
    -e DT_VAULT_KEYS_FILE=/run/dt-secrets/vault-keys \
    "ghcr.io/davidtacer-com/dt-mail-api:$(cat /opt/dt-mail/DEPLOYED_SHA)" \
    node node_modules/@dt-mail/vault/dist/cli.js rotate; echo "vault check exit=$?"
  echo "restore drill took $(( $(date +%s) - T0 )) s"
  docker rm -f -v "$D" >/dev/null && echo "drill container removed"
else echo "WRONG SERVER — STOP"; fi
```

**Preverjanje:**
- `pg_restore exit=0`.
- V obeh seznamih (DRILL in PROD) `last migration` = `0055_ai_openai_provider` in enako število `migrations`.
- `users`, `mailboxes`, `credentials`, `folders` so v DRILL enaki kot v PROD ali malo manjši (kopija je od 03:15).
  `messages`, `threads`, `message_bodies` so v DRILL malo manjši: pošta, ki je prišla po 03:15.
- Vault: `rewrapped N` (N = število `credentials`), **nobene** vrstice `could not open credential`,
  `vault check exit=0`. Ta korak piše samo v začasno kopijo: vsebnik je v omrežju vsebnika `dt-mail-restore-drill`,
  ki nima povezave nikamor drugam.
- `restore drill took … s`: to je naš čas obnove baze (zapišemo ga kot RTO).
- `drill container removed`.

Če se kaj ustavi na sredini (napaka, Ctrl-C), samo pojdi na korak 4: ta pospravi.

## Korak 4: Pospravljanje in preverjanje produkcije (strežnik)

```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  docker rm -f -v dt-mail-restore-drill 2>/dev/null; docker ps -a --filter name=dt-mail-restore-drill --format '{{.Names}}' | wc -l
  docker ps --format '{{.Names}}\t{{.Status}}' | grep dt-mail
  curl -fsS https://dtmail.davidtacer.com/api/v1/health; echo
  curl -fsS https://app.rendera.si/api/health; echo
  curl -sS -o /dev/null -w 'crm: %{http_code}\n' https://crm.rendera.si
  docker ps --format '{{.Names}}\t{{.Status}}' | grep rendera
  pm2 ls
else echo "WRONG SERVER — STOP"; fi
```

**Preverjanje:** `0` (ostankov ni), pet `dt-mail-*` vsebnikov *Up (healthy)*, dt-mail health `"status":"ok"` in
SHA `9e1aad6…`, Rendera kot v `docs/SERVER.md` §A.7 (`"db":"ok"`, crm 200 ali 302, rendera vsebniki *Up*,
`push-server` online).

## Korak 5: Ali kopija vault ključa v upravitelju gesel ustreza strežniku

Brez kopije tega ključa obnova na **novem** strežniku ne odklene gesel nabiralnikov. Primerjamo samo prvih 12 znakov
zgoščene vrednosti (hash); ključ sam se nikjer ne izpiše.

Na strežniku:
```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  grep -c '^v[0-9]*:' /opt/dt-mail/secrets/vault-keys
  grep '^v[0-9]*:' /opt/dt-mail/secrets/vault-keys | sha256sum | cut -c1-12
else echo "WRONG SERVER — STOP"; fi
```
Na Macu: v upravitelju gesel kopiraj vrstico ključa (`v1:…`) v odložišče, nato:
```bash
printf '%s\n' "$(pbpaste)" | shasum -a 256 | cut -c1-12; pbcopy < /dev/null
```

**Preverjanje:** strežnik izpiše `1` (ena različica ključa) in 12 znakov; Mac izpiše **istih** 12 znakov. Če se ne
ujemata: ne spreminjaj ničesar na strežniku, samo javi Claudu (rešitev je nova kopija v upravitelju gesel).

## Korak 6: Vaja za rollback (GitHub, 10 min, kratek čas starejše verzije)

Med `20ba7f6` (release #246) in `9e1aad6` (release #249) ni migracije, zato je vaja varna: aplikacija za 2–3 minute
teče na prejšnji verziji (brez polepšane vrstice "Čaka na odgovor"), nato jo vrneš.

1. GitHub → *Actions* → *Deploy prod* → *Run workflow*, branch `main`, SHA:
   `20ba7f6dd0ab722d8fa740f5b627b380ec779ee1`. Počakaj na zelen zaključek in čas zapiši.
2. https://dtmail.davidtacer.com/api/v1/health mora kazati `"sha":"20ba7f6dd0ab…"`.
3. Ponovi *Run workflow* s SHA `9e1aad6f89051c94f84ff6151044189eac86340b`.
4. Health spet kaže `"sha":"9e1aad6…"`, stran se odpre, nova pošta prihaja.

**Preverjanje:** oba zagona zelena, health v vsakem koraku kaže pričakovani SHA. Med zamenjavo lahko UptimeRobot iz
koraka 1 pošlje kratek "down"; to je pričakovano. Pošlji Claudu povezavi do obeh
zagonov.

## Korak 7: Kopija varnostne kopije izven strežnika (začasno, 5 min)

Dokler se ne odločiš za stalno rešitev (spodaj), občasno prenesi najnovejšo kopijo na Mac. Ukaz na strežniku samo
bere. Kopija vsebuje pošto in šifrirana gesla, zato jo hrani samo na šifriranem disku (FileVault) in **nikoli**
skupaj z vault ključem.

Na Macu:
```bash
mkdir -p ~/dt-mail-backups && chmod 700 ~/dt-mail-backups
f=$(ssh root@178.105.246.70 'hostname -I | grep -q 178.105.246.70 && ls -1t /opt/dt-mail/backups/dtmail-*.dump | head -n 1')
echo "$f"; scp "root@178.105.246.70:$f" ~/dt-mail-backups/
ssh root@178.105.246.70 "sha256sum '$f'" | cut -c1-16; shasum -a 256 ~/dt-mail-backups/$(basename "$f") | cut -c1-16
```

**Preverjanje:** ime datoteke se izpiše (prazno = napačen strežnik ali ni kopije), obe zgoščeni vrednosti sta enaki.

---

## Kaj pošlješ Claudu

Izpise korakov 2, 3, 4 in 5 (vse brez skrivnosti: samo števila, imena datotek in kratki hashi), povezavi do zagonov
iz koraka 6, in kaj si izbral pri odločitvah spodaj. Claude jih vpiše v `docs/SERVER.md` §B.2 in feedback TASK-024.

## Odločitve zate

1. **Stalna kopija izven strežnika** (druga plast, ki jo zahtevajo pravila). Predlog: Hetzner Storage Box (nekaj
   evrov na mesec), kamor `backup.sh` vsako noč pošlje kopijo; Claude pripravi skripto in bloke. Alternativa:
   Hetzner Backups za cel strežnik, kar pa vključuje tudi Renderine podatke in je tvoja odločitev zanje.
2. **Opozorilo za nočno kopijo:** Healthchecks.io (brezplačno) ali drug ping servis, ki ga izbereš.
