# BLELab → App nativo: brief de build (handoff para Claude Code)

## Objetivo
Transformar o web app `jbl-sweep.html` (controle de caixas JBL por BLE) num app nativo
de iPhone, ganhando o que o Web Bluetooth no iOS NÃO permite:
- **Scan BLE com RSSI** (sinal por dispositivo) — não existe no Safari/Bluefy.
- **Auto-conexão** sem a listinha do sistema a cada dispositivo.
- **Gráfico de proximidade (RSSI ao longo do tempo)** para localizar/aproximar fisicamente.

Uso pessoal, **não será publicado** (sideload). Dono usa iPhone; tem Windows; conta Apple
de desenvolvedor expirada → instalação via **AltStore** (reassinar a cada 7 dias).

## Stack escolhido: Capacitor
Motivo: reaproveita 100% da UI e da lógica JS já validada em `jbl-sweep.html`. Só troca a
camada Bluetooth por um plugin nativo.
- Framework: **Capacitor** (empacota o HTML/JS atual numa WebView nativa).
- Plugin BLE: **`@capacitor-community/bluetooth-le`** (scan com RSSI, connect por deviceId
  sem UI, read/write/notify, descritores).
- Build iOS do Windows: **Codemagic** (CI na nuvem, gera IPA; sem precisar de Mac).
- Instalação: **AltStore** (assina com Apple ID grátis; validade 7 dias).

NÃO usar Expo/EAS (é para React Native, não Capacitor).

## Arquitetura: adaptador BLE (passo 1, o mais importante)
Pôr TODAS as chamadas Bluetooth atrás de uma interface única, para o mesmo código rodar
como web (hoje) e como app (plugin). Interface sugerida:

```
BleAdapter {
  requestDevice(filters)            // web: navigator.bluetooth; nativo: scan + pick/auto
  startScan(onResult)               // SÓ nativo: callback com {deviceId, name, rssi}
  stopScan()
  connect(deviceId)                 // nativo: sem UI; web: via objeto device
  disconnect(deviceId)
  write(deviceId, svc, chr, bytes)
  startNotifications(deviceId, svc, chr, onValue)
}
```
- Implementação web: embrulha `navigator.bluetooth` (comportamento atual).
- Implementação nativa: embrulha `@capacitor-community/bluetooth-le`.
- Detectar plataforma com `Capacitor.isNativePlatform()`.

Com isso a migração é incremental e não quebra o que funciona.

## Features a portar (já prontas em jbl-sweep.html)
- Controle: Ler EQ/detectar, estado detalhado, Ler info (nome/MAC/bateria), set-all com
  leitura de volta, presets, pulso/loop, testar limites, **Achar o mínimo real**, energia.
- Sondar: varredura de features, comando cru, canais .com/.cnl.
- Explorar: explorador BLE genérico, identificar aparelho.
- **Casa (lote):** fila que conecta em cada caixa, aplica valor fixo OU mínimo/máximo real,
  log por caixa, resumo com valor final, retry das que falharam.
- Log global exportável.

## Features NOVAS (só possíveis no nativo)
1. **Radar de RSSI:** `startScan` contínuo filtrando `namePrefix "JBL"`. Lista cada caixa
   com RSSI ao vivo. Substitui o cadastro manual do modo Casa.
2. **Gráfico de proximidade por dispositivo:** série temporal do RSSI (ex.: últimos 60 s),
   uma linha por caixa. Andar → ver a linha subir ao se aproximar. (Era a função de
   "identificar/aproximar" que o dono queria; impossível no web iOS.)
3. **Modo Casa hands-free de verdade:** com scan, conecta sozinho em quem está no alcance,
   sem o cadastro de um toque por caixa.

## Dispositivos não identificados e outras marcas (nativo)
- No modo Casa, quando uma caixa conecta mas NÃO é reconhecida (nem AA nem DD), rodar
  automaticamente uma **exploração completa** (enumerar todos os serviços + características,
  ler valores legíveis e descritores) e **anexar ao log final** daquele dispositivo.
- Esses dumps são o material de RE para, depois, adicionar codecs de outras marcas/modelos.
- Marcar o dispositivo como "explorado (desconhecido)" e não ficar retentando controle nele.
- IMPORTANTE (diferença de plataforma): no **nativo** o scan enumera TODOS os serviços
  (sem allowlist) → exploração real. No **web** o `getPrimaryServices()` só devolve serviços
  pré-declarados em `optionalServices` → exploração de marca desconhecida é inviável. Logo,
  auto-exploração ampla e suporte a outras marcas são **recursos exclusivos do app nativo**.

## Concorrência e prioridade por proximidade (resolve "a fila demora e eu já saí de perto")
- Web (já feito): conectar em TODAS as pendentes em paralelo (Promise.all), processar
  (aplicar EQ) em série e rápido. Assim a caixa perto conecta na hora, sem esperar a fila.
  Limitação do processamento em série: o estado de notificação é global; por isso só o
  CONNECT é paralelo, o ajuste é um de cada vez (é rápido, <1 s).
- Nativo (ideal): com RSSI, não usar fila cega. Usar **prioridade por proximidade** — a cada
  momento, agir primeiro na caixa de **maior RSSI** (a mais perto de quem anda). Opcional:
  contexto BLE isolado por dispositivo (buffers/char próprios) para permitir ajuste em
  paralelo de verdade, sem o estado global do web. Isso elimina o problema do usuário andar
  e a fila ainda estar numa caixa distante.

## Filtro de proximidade por RSSI (nativo) — resolve o problema das 100+ caixas
- O ambiente tem 100+ dispositivos BLE. Sem filtro de marca isso é impraticável.
- No nativo, usar o **RSSI do scan** como filtro de proximidade: só considerar/agir em
  dispositivos acima de um limiar (ex.: RSSI > −60 dBm, ajustável por slider).
- Assim dá pra escanear TUDO (sem filtro de nome) e mexer só no que está perto de quem anda.
- Combinar com o gráfico de RSSI: o usuário anda, vê o sinal subir, e o app age quando entra
  no limiar.
- No **web** isso é impossível (sem scan/sem RSSI); a versão web permanece filtrada por nome
  "JBL" e com seleção manual. Não há solução limpa para 100+ dispositivos no web — é esperado.

## Protocolo JBL (resumo para portar FIEL)
Serviço de controle (ASCII "excelpoint.com"):
`65786365-6C70-6F69-6E74-2E636F6D0000`
- Write: `...0002`  | Notify/Read: `...0001`
- Segundo canal (.cnl): `...2E636E6C0000` (pouco usado; sob demanda).

Duas gerações:
- **AA (Boombox 2/3, família legada):** frames `AA <cmd> <len> <payload>`.
  - Ler EQ: `AA6C0100` → resposta `AA6D...` (pode vir fragmentada em 2 pacotes; reassemblar).
  - **Decode de ganho (CORREÇÃO IMPORTANTE):** a resposta tem DOIS blocos `C1`. Pegar o
    bloco no formato do SET: `C1 03 01 g1 02 g2 03 g3`. Os ganhos são `g1,g2,g3` como
    int8 com sinal. NÃO pegar o primeiro `C1` (aquele traz os ÍNDICES das bandas 01/02/03,
    não os ganhos — bug antigo que dava "+1,+2,+3").
  - Set EQ: `AA 6E 08 C1 03 01 <g1> 02 <g2> 03 <g3>` (3 bandas: grave/médio/agudo; int8).
  - Mínimo real saturado da Boombox 3: **−10** (F6). Ela clampa o VALOR GUARDADO aí, então
    dá pra achar o mínimo por "ler de volta até divergir".
  - Info: `AA1100` → vários `AA12` TLV: C1=nome, 42=produto, 43=cor, 44=bateria(&0x7F),
    46=canal, 47=fonte, 48=MAC(6 bytes), 4A=?. (Rajada pesada; usar sob demanda.)
  - Desligar (candidato a confirmar): `AA3400`. Bipe/identificar: `AA3100`.
- **DD / "Protocol 4" (Boombox 4):** frames `00 DD` + cmd u16 LE + `01 00` + payloadLen
  u16 LE + TLV [feature u16 LE, len u16 LE, valor].
  - Ler EQ: `00DD020001000500010E0100FF` → resposta com feature `0x0E02`.
  - EQ: 7 bandas (125/250/500/1k/2k/4k/8k Hz). Valor = header de 19 bytes
    (EQID, CatState, BandCount, Calibração f32 BE, SampleRate u32 BE=48000, GanhoL f32 BE,
    GanhoR f32 BE) + N bandas de 13 bytes (tipo 1B, freq f32 BE, ganho f32 BE, Q f32 BE).
    Ganho da banda i no offset 19 + i*13 + 5.
  - Set EQ: reescrever o bloco lido trocando os ganhos (precisa ler antes como molde).
  - IMPORTANTE: o ganho DD é f32 e a caixa **guarda e devolve qualquer valor** (−60, −70…),
    NÃO satura na leitura — só o áudio satura. Logo, "achar mínimo por divergência de leitura"
    NÃO funciona no DD (funciona no AA). Para DD: usar valor fixo ou um limite definido pelo
    usuário, não auto-detecção por readback.
  - MAC via GET `00DD0100010002000a00` — **derruba a Boombox 4** em algumas firmwares;
    evitar no fluxo automático.
  - Desligar (tag 0x0011): `00DD020001000600110002000000`.

Detecção de protocolo: tentar ler DD; se não parsear, tentar AA.

## NÃO controlável (registrar e pular)
- **PartyBox (ex.: 310):** expõe o mesmo serviço mas **não responde por BLE**. O controle
  dela roda por **Bluetooth Clássico (GATT/ATT em PSM 31)**, que nem o CoreBluetooth do iOS
  fala. Fora de alcance para iPhone (nativo inclusive). Projeto de referência (Linux/HA):
  github.com/BaggaBruh/jbl-partybox-ha. No app: detectar "EQ não reconhecido" → logar
  "provável PartyBox, não controlável por BLE" e não retentar.

## Conexão robusta (lições do web app)
- Conexão mínima: conectar, pegar serviço, ativar notify e PARAR. Não disparar leituras
  pesadas no connect (a rajada derruba links fracos, sobretudo a distância/bateria baixa).
- Ler EQ / info sob demanda (botões), com timeout por operação.
- Link cai muito com sinal fraco → o gráfico de RSSI ajuda a manter a caixa perto.
- Caixa que anuncia "Connectable: No" (ex.: Boombox 2 presa em áudio/controle ocupado):
  não dá pra conectar; orientar liberar o slot de controle / modo de pareamento.

## Pipeline de build
1. `npm create @capacitor/app` → copiar `jbl-sweep.html` + assets para `www/` (ou `dist/`).
2. `npm i @capacitor-community/bluetooth-le` ; `npx cap add ios`.
3. Info.plist: `NSBluetoothAlwaysUsageDescription` (e background mode `bluetooth-central`
   se quiser scan com tela apagada — iOS limita bastante).
4. Codemagic: workflow iOS (sem code signing automático, ou ad-hoc) → artefato **.ipa**.
5. AltStore: instalar o .ipa (assina com Apple ID; renovar a cada 7 dias).

## Ordem sugerida de trabalho (no Claude Code)
1. Refatorar `jbl-sweep.html` extraindo o BleAdapter (web). App continua funcionando no Bluefy.
2. Scaffold Capacitor + plugin; rodar a WebView com a impl web ainda.
3. Implementar o BleAdapter nativo (plugin) e trocar por `isNativePlatform()`.
4. Adicionar scan/RSSI + gráfico de proximidade.
5. Trocar o cadastro manual do modo Casa por scan automático.
6. Configurar Codemagic; gerar IPA; instalar via AltStore; testar com as caixas.
