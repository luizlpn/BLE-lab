# JBL Killer

Controle BLE das **suas** caixas JBL (EQ, info, desligar, modo lote) — agora como **app iOS nativo**
via Capacitor, com os ganhos que o Web Bluetooth no iPhone não dá:

- **Scan com RSSI** (sinal por dispositivo) — aba **Radar**.
- **Gráfico de proximidade** (RSSI ao longo do tempo, uma linha por caixa) — ande e veja o sinal subir.
- **Auto-conexão** por `deviceId`, sem a lista do sistema a cada caixa.
- **Modo Casa hands-free**: varre sozinho e age nas caixas **mais próximas** (acima de um limiar de RSSI
  ajustável), priorizando sempre a de sinal mais forte.
- **Auto-exploração** de aparelhos desconhecidos (enumera todos os serviços/características → material de RE).

A mesma base roda como **web** (no Bluefy/Safari, igual ao `reference/jbl-sweep.html` original) e como
**app nativo**. A escolha é automática por `Capacitor.isNativePlatform()`.

> Uso pessoal, nas suas próprias caixas, na sua casa. Não é para publicação.

---

## Arquitetura

Tudo que fala Bluetooth passa por **uma interface única** (`BleAdapter`), com duas implementações:

```
src/
  main.js              Lógica do app + ligação com o DOM (todas as abas/fluxos)
  rssi.js              Gráfico de proximidade (canvas puro, sem libs)
  style.css            Estilos
  protocol/
    jbl.js             Protocolo JBL FIEL (UUIDs, frames, parse AA/DD) — lógica pura, sem BLE/DOM
  ble/
    adapter.js         Seleciona a implementação por plataforma (getBle())
    web-adapter.js     Web: embrulha navigator.bluetooth (comportamento atual)
    native-adapter.js  Nativo: embrulha @capacitor-community/bluetooth-le (scan + RSSI)
index.html             Entry do Vite (markup)
```

A migração foi **incremental e fiel**: a lógica de protocolo (decodificação AA/DD, inclusive a correção
do bloco `C1` no formato do SET) é idêntica à do web app validado. Só a camada de I/O BLE mudou de
"guardar objetos de característica" para "`adapter.write(deviceId, serviço, caract, bytes)`", o que permite
rodar igual em web e nativo e suportar várias caixas (modo Casa) com o mesmo código.

### Diferenças de plataforma (por limitação do iOS, não do app)

| Recurso                         | Web (Bluefy/Safari) | App nativo |
|---------------------------------|:-------------------:|:----------:|
| Controle de EQ / info / desligar| ✅                  | ✅         |
| Modo Casa (lista cadastrada)    | ✅ (1 toque/caixa)  | ✅         |
| Scan contínuo com RSSI (Radar)  | ❌                  | ✅         |
| Gráfico de proximidade          | ❌                  | ✅         |
| Casa hands-free (sem cadastro)  | ❌                  | ✅         |
| Explorar **todos** os serviços  | ❌ (só allowlist)   | ✅         |

---

## Rodar a versão web (desenvolvimento)

```bash
npm install
npm run dev        # servidor em http://localhost:5173
npm run build      # gera dist/ (produção)
npm run preview    # serve o dist/ em http://localhost:4173
```

Web Bluetooth **exige HTTPS** (ou localhost). Para testar no iPhone pelo **Bluefy**, hospede o `dist/`
num lugar com HTTPS (ex.: GitHub Pages, Netlify) e abra a URL no Bluefy. No desktop, o Chrome/Edge
servem para desenvolver (o Safari no Mac não tem Web Bluetooth).

---

## Gerar o app iOS (sem Mac) e instalar

O build iOS roda na nuvem (**Codemagic**) e o app é instalado por **AltStore** (reassinado a cada 7 dias
com um Apple ID grátis). Não é preciso configurar certificados: o IPA sai **sem assinatura** de propósito;
o AltStore assina na hora de instalar.

### 1. Subir o repo para o GitHub
```bash
git init
git add .
git commit -m "JBL Killer: app Capacitor (web + iOS)"
# crie um repo no GitHub e:
git remote add origin https://github.com/<voce>/jbl-killer.git
git push -u origin main
```
> `node_modules/`, `dist/`, `ios/` e `*.ipa` ficam fora do git (ver `.gitignore`). A pasta `ios/` é
> **gerada no CI** — não precisa (nem deve) versionar.

### 2. Rodar no Codemagic
1. Em [codemagic.io](https://codemagic.io), conecte o repositório.
2. Ele detecta o `codemagic.yaml`. Rode o workflow **`ios-sideload`**.
3. Ao terminar, baixe o artefato **`JBLKiller-unsigned.ipa`**.

O `codemagic.yaml` já: instala deps, faz `npm run build`, roda `npx cap add ios` + `cap sync`,
injeta no `Info.plist` a permissão de Bluetooth (`NSBluetoothAlwaysUsageDescription`) e o modo
`bluetooth-central`, compila sem assinatura e empacota o `.ipa`.

### 3. Instalar pelo AltStore
1. Tenha o **AltServer** no Windows e o **AltStore** instalado no iPhone (altstore.io).
2. No AltStore do iPhone → aba **My Apps** → **+** → escolha o `JBLKiller-unsigned.ipa`.
3. Autentique com seu **Apple ID grátis**. O app instala com validade de **7 dias**
   (reabra o AltStore com o AltServer por perto para renovar).

### 4. Na primeira abertura
O iOS vai pedir permissão de **Bluetooth** — aceite. Depois é só usar a aba **Radar** para ver as caixas
por RSSI e o **Casa hands-free** para ajustar as próximas de você.

---

## Notas de protocolo

O protocolo JBL (gerações **AA** = Boombox 2/3 e **DD/"Protocol 4"** = Boombox 4), o decode de ganho,
os limites reais, PartyBox (não controlável por BLE) etc. estão documentados em
[`reference/APP-BUILD-BRIEF.md`](reference/APP-BUILD-BRIEF.md). A implementação fiel está em
[`src/protocol/jbl.js`](src/protocol/jbl.js).

Pontos que valem lembrar:
- **AA (Boombox 3):** ganho `int8`, 3 bandas. O mínimo real satura (~−10) → "Achar o mínimo real" funciona.
- **DD (Boombox 4):** ganho `f32`, a caixa guarda/devolve qualquer valor (o áudio é que satura) → para
  mínimo, use valor fixo, não auto-detecção por readback.
- **Conexão robusta:** conectar, ativar notify e parar. Leituras pesadas são sob demanda (botões), para
  não derrubar links fracos — por isso o gráfico de RSSI ajuda a manter a caixa perto.
- **PartyBox:** responde só por Bluetooth Clássico (não BLE) → o app detecta "EQ não reconhecido",
  registra e não fica retentando.

---

## Stack

- [Capacitor 7](https://capacitorjs.com/) — empacota o HTML/JS numa WebView nativa.
- [`@capacitor-community/bluetooth-le`](https://github.com/capacitor-community/bluetooth-le) — BLE nativo
  (scan com RSSI, connect por deviceId, read/write/notify, enumeração de serviços).
- [Vite 6](https://vitejs.dev/) — bundler (deixa o `import` do plugin limpo; o mesmo build serve web e app).
- [Codemagic](https://codemagic.io/) — CI iOS na nuvem (gera o `.ipa` sem Mac).
- [AltStore](https://altstore.io/) — sideload com Apple ID grátis (renova a cada 7 dias).
