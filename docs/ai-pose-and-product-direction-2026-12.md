# RiderLens — Decisões Técnicas (IA vs RTMPose) e Direção de Produto

Data: 24 de dezembro de 2026  
Referência Git: `main` (worker v49 + preparação mobile `1.0.6`), branch arquivado `exp/pose-recovery` (`2bbefc2`)

Este documento consolida o que foi publicado no worker em dezembro de 2026, os resultados dos benchmarks de pose e análise de saltos com IA, e o plano de produto para o próximo ciclo.

---

## 1. Estado do worker em produção e Git

- **Fly.io Release 49 (publicado a 18 dez. 2026)**:
  - **Recuperação após oclusão (*reacquire*)** em `worker/app/pose_engine.py`: quando o ciclista passa atrás de um obstáculo (ex.: árvore) e reaparece, o motor confirma identidade (caixa + cor da camisola em 2 deteções consecutivas) e retoma o esqueleto. Validado no vídeo partilhado do utilizador: **77/77 frames** recuperados após a árvore.
  - **Compressão dos vídeos de resultado**: redução de ~38% no tamanho do payload (ex.: 29,1 MB → 18,0 MB mantendo 1080p / 60 fps) para reduzir falhas de download no iOS.
  - **Paragem automática em inatividade** (`worker/app/serve.py`, `RIDERLENS_IDLE_SECONDS=300`): desliga a máquina após 5 min sem trabalho pendente e arranca automaticamente no pedido seguinte (~8,5 s cold start), baixando o custo mensal de ~$34,29 (24/7) para um objetivo de ~$3–5 consoante utilização.
  - **Motion Lab**: vista técnica nas páginas públicas de partilha (`worker/app/motion.py`, `share-technical.*`).
- **Reconciliação Git (23 dez. 2026)**:
  - `main` (`6c14441`) sincronizada com todo o trabalho do worker entregue; **209/209 testes** do worker a passar.
  - Experiência local do 2.º recorte do RTMPose arquivada em `exp/pose-recovery` (`2bbefc2`, 217/217 testes).

---

## 2. Conclusões dos benchmarks: RTMPose vs IA Visual

Artefactos locais (ignorados pelo Git):
- `release-artifacts/pose-11-modelos-20261220/` — 11 modelos (OpenAI, Google, Anthropic) vs RTMPose em 9 fotogramas (36 pontos).
- `release-artifacts/gemini-20261220/` — 165 chamadas Gemini em 4 trechos (salto curto, queda, câmara lenta, negativo sem salto).
- `release-artifacts/pose-local-20261220/` — benchmark temporal local do 2.º recorte do RTMPose em 4 vídeos completos (651 frames, 100% e 50% de resolução).

### 2.1. Esqueleto frame-a-frame → manter RTMPose
- Com as 36 marcações de referência revistas pelo António nas 9 imagens:
  - **Gemini Carbon direto**: 36/36, mediana **5,47 px** (~3 s/foto, ~$0,006/foto).
  - **RTMPose + 2.º recorte local**: 36/36, mediana **5,88 px** (local, $0).
  - **RTMPose atual**: 35/36, mediana **6,10 px** (local, ~70–104 ms/frame em vídeo, $0).
  - Modelos rápidos/baratos de IA (Flash-Lite `17,53 px`, Luna `20,27 px`, Opus `81,02 px`, Haiku `100,90 px`) ficaram muito abaixo do RTMPose.
- **Decisão**: manter **RTMPose** para o esqueleto contínuo. Usar VLM frame-a-frame seria ~30× mais lento e custaria ~$0,90 por clipe de 150 frames sem ganho prático equivalente.

### 2.2. Experiência do 2.º recorte local → arquivada em `exp/pose-recovery`
- Em 4 vídeos completos (651 frames a resolução original), a variante B (*fallback* só quando 3 de 4 pontos de um lado são detetados) reduziu falhas apenas de **15 para 13** (**+2 frames** recuperados), sem ganho de estabilidade (*jitter*) e sem impacto em oclusões completas ou desfoque forte (onde não existem 3 pontos fiáveis para ancorar o recorte).
- **Decisão**: não publicar nem investir mais tempo neste caminho agora; mantido em `exp/pose-recovery` para referência futura.

### 2.3. Análise de saltos com IA → avançar com Gemini em MP4 a 10 FPS
- Nos 4 trechos testados (incluindo queda, câmara lenta e negativo), enviar o **MP4 a 10 FPS** para Gemini obteve **20/20 classificações corretas** nos 5 modelos, tanto **só vídeo** como **vídeo + RTMPose**.
- Enviar os dados do RTMPose junto com o vídeo aumentou os tokens de entrada em **+89%** (`60.042 → 113.340`) sem melhorar a classificação.
- Custo estimado por **1.000 análises** (só vídeo MP4 10 FPS): Flash-Lite ~$1,06 | Flash ~$2,39 | Helium ~$9,49.
- **Limitações comprovadas**:
  - Os timestamps devolvidos divergem (~0,2–0,6 s) e a deteção de câmara lenta oscilou nos mesmos clipes.
  - Como em `worker/app/flight.py` a altura cresce com o quadrado do tempo ($h = g T^2 / 8$), **não se deve alimentar o cálculo automático de altura com tempos da IA** sem deteção fiável de câmara lenta e contacto das rodas.
  - Ainda **não existem testes validados** com exemplos reais de *scrub*, *whip*, *tabletop* e *absorção*.

---

## 3. Direção de produto: o que a IA genérica não substitui

Um chat de IA genérico analisa um vídeo isolado e esquece-o. O valor defensável do RiderLens é ser a **memória visual de treino do ciclista**, combinando esqueleto local, organização por salto, comparação visual e acompanhamento longitudinal.

### 3.1. Prioridades P0 + Paywall (lançamento live + build `1.0.6`)
- **Já publicado ao vivo (23 dez. 2026, sem rebuild)**:
  - **Free Trial de 7 dias** ativo no plano anual na App Store (`riderlens.pro.annual`) e na Google Play (`riderlens_pro_v1:annual` → `annual-free-trial-7d`), mantendo preços base (`$24.99/ano` US · `€29.99/ano` UE).
  - Nova paywall **`RiderLens Pro - 7 Day Trial (v2)`** publicada como *Current* (`pro_trial_v2`) com imagem hero original renderizada pelo RTMPose (`marketing/paywall/paywall-hero-clean.jpg`) e CTA `Start 7-day free trial`.
- **Implementado no código para a build `1.0.6` (185/185 testes + `tsc` a verde)**:
  1. **Reserva de créditos + 3 análises grátis totais**: migração `v2 → v3` com reserva ao submeter, confirmação apenas com pose útil (`hasUsefulPose`) e libertação automática em falha definitiva, vídeo sem ciclista ou eliminação antes de concluir.
  2. **Exposição da paywall**: pill `3 left · Pro` / `PRO` no cabeçalho da Home, cartão `RiderLens Pro` no topo de Settings, `Support ID` numa só linha (`••••150950`, copiando o ID completo) e paywall dispensável 1× após fechar o 1.º salto analisado.
  3. **Privacidade nas partilhas**: confirmação explícita antes de publicar link público, envio de nome apenas por opt-in (`shared_by_name`), persistência local de `shareId` + `shareDeleteToken` e limpeza do link ao fazer `Rebuild`.
  4. **Splash Android 12+**: `android.image: "./assets/adaptive-icon.png"` (`#bcfa18`) em `app.json` para eliminar o recorte circular do texto.
- **Pendente operacional**: ligar Google RTDN no RevenueCat (Android) e alinhar texto do site/lojas sobre *airtime*/altura.

### 3.2. Prioridades P1 (diferenciação e retenção — `1.0.7` / `1.1`)
0. **Onboarding leve de 3 passos (sem formulários de medidas corporais)**: *1. Ver esqueleto em ação → 2. Como filmar de lado → 3. Trial de 7 dias / Continuar com 3 grátis*. (Medidas como *arm span* ficam opcionais em Settings; para altura 2D, braços/pernas sofrem *foreshortening* e *panning* vertical, pelo que tempo de voo em velocidade real continua a ser mais fiável.)
1. **Avaliação IA do salto + tipo de salto** (Gemini MP4 a 10 FPS):
   - **Auto-detect** por defeito (mantendo simplicidade *capture-first*), com **correção opcional em 1 toque** (*"Isto era um scrub"*).
   - **Taxonomia inicial segura**: `straight_jump`, `absorption`, `drop`, `bunnyhop`, `crash`, `no_jump`, `style_or_off_plane` (sugerindo `whip`/`scrub`/`tabletop` apenas quando o ângulo permite, com **abstenção honesta** em vista puramente lateral para não confundir manobra intencional com erro).
   - **Saída útil**: resumo por fase (Aproximação, Saída, Voo, Aterragem) com timestamps clicáveis e **1 foco prático** para a próxima descida. Sem pontuações arbitrárias de 0–100.
2. **Pastas por Spot / Salto + marcação "Meu vs Amigo"**:
   - Agrupar tentativas do **mesmo salto/trilho** (comparar saltos em rampas diferentes engana; no mesmo spot a evolução é real).
   - Separar saltos do próprio ciclista dos vídeos de amigos filmados no mesmo telemóvel.
3. **Comparação lado-a-lado sincronizada**:
   - Escolher duas tentativas (ex.: hoje vs há 1 mês no mesmo salto), alinhadas automaticamente pelo instante de descolagem (`takeoff`), em câmara lenta e frame-a-frame.
4. **Evolução longitudinal com IA**:
   - Ler os últimos *N* saltos marcados como *"Meu"* (num spot ou globalmente) e devolver: o que melhorou, o padrão que continua a repetir-se e 1 foco para a sessão seguinte.
   - *(Futuro opcional)*: associar um snapshot leve da bicicleta/suspensão da Garagem sem reabrir separadores antigos na navegação principal.

---

## 4. Próximo passo de validação (antes de mexer na app)

1. Reunir **15–20 clipes reais etiquetados** pelo António: *straight jump*, *absorção*, *whip/scrub/tabletop* (em vista lateral e 3/4), erros reais/quedas, câmara lenta e negativos (`no_jump`).
2. Testar offline (reaproveitando o `/dev` Analysis Lab do worker) com **Gemini MP4 a 10 FPS** (só vídeo vs vídeo + métricas RTMPose) e com regra explícita de abstenção em vista lateral.
3. **Critério para avançar para integração na app**:
   - **0 erros graves** (nunca classificar queda como salto limpo nem criticar uma manobra limpa como erro grave);
   - **≥85% de acerto** na classificação, incluindo abstenção honesta quando o ângulo não permite julgar.
