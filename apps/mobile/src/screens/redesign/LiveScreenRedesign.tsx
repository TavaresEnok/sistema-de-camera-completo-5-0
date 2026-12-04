/**
 * Câmera ao vivo (redesign) — réplica da tela "Câmera" do mockup, REUSANDO os componentes
 * de vídeo reais (LiveVideo/PlaybackVideo) e os callbacks do App (PTZ, gravar, snapshot,
 * playback). Layout do handoff: header + player 16:10 + segmented Ao vivo/Gravações +
 * barra de ações redonda + pad PTZ + lista de gravações.
 */
import * as ScreenOrientation from 'expo-screen-orientation';
import * as Sharing from 'expo-sharing';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DetectionOverlay } from '../../components/DetectionOverlay';
import { LiveVideo, PlaybackVideo, type LiveStatus } from '../../components/VideoPlayers';
import { useTheme } from '../../theme/ThemeProvider';
import { Icon, type IconName } from '../../components/Icon';
import type { SavedClip } from '../../services/clips';
import type { ActivePlayback, Camera, Direction, LiveDetection, Recording } from '../../types';
import { isOnlineStatus, ptzLabel } from '../../utils/camera-view';
import { localDateKey } from '../../utils/format';
import { useLiveQuality } from '../../hooks/useLiveQuality';
import { useCameraWorkflow } from '../../components/CameraWorkflowContext';

const TITLE = 'Sora';
const UI = 'InstrumentSans';
const MONO = 'JetBrainsMono';
const TIMELINE_HOUR_WIDTH = 78;
const TIMELINE_WIDTH = 24 * TIMELINE_HOUR_WIDTH;

interface Props {
  camera: Camera;
  topInset: number;
  streamUrl: string | null;
  whepUrl: string | null;
  posterUrl: string | null;
  /** HLS original, mantido como recuperação de compatibilidade. */
  hdUrl: string | null;
  /** WebRTC/WHEP original: caminho prioritário e de baixa latência do HD+. */
  hdWhepUrl: string | null;
  onRequestHd: () => Promise<boolean>;
  onExitHd: () => Promise<boolean>;
  recordings: Recording[];
  recordingsLoading: boolean;
  recordingsLoadingMore: boolean;
  recordingsError: string | null;
  recordingsTotal: number;
  recordingDate: string;
  activePlayback: ActivePlayback | null;
  recordingActive: boolean;
  recordingBusy: boolean;
  systemRecordingActive?: boolean;
  systemRecordingBusy?: boolean;
  onToggleSystemRecording?: (camera: Camera) => void;
  snapshotBusy: boolean;
  ptzActive: Direction | null;
  ptzFeedback: string | null;
  /** Permissão efetiva: perfil do usuário E acesso à câmera já avaliados pelo App. */
  canPtz: boolean;
  /** Caixas da IA sobre o vivo (desenhadas na tela cheia, onde o fit é exato). */
  detections: LiveDetection[];
  canPlayback: boolean;
  canDownload: boolean;
  downloadingIds: string[];
  myRecordings: SavedClip[];
  notificationsMuted: boolean;
  onToggleNotifications: (c: Camera) => void;
  /** Áudio ao vivo: quem pede o perfil com som ao servidor é o App. */
  audioLigado?: boolean;
  onAudioLigadoChange?: (ligado: boolean) => void;
  onBack: () => void;
  onSendPtz: (d: Direction) => void;
  onToggleRecording: (c: Camera) => void;
  onSnapshot: (c: Camera) => void;
  onOpenPlayback: (r: Recording, initialPositionSeconds?: number) => void;
  onClosePlayback: () => void;
  onRetryPlayback: () => void;
  /** Gravação cujo token está sendo emitido (retorno imediato ao toque). */
  abrindoGravacaoId?: string | null;
  /** Degrau de codec: pede a versão compatível quando o original não decodifica. */
  onNaoDecodificou: () => boolean;
  /** Posição corrente, para retomar o ponto ao trocar a URL. */
  onProgressoPlayback: (segundos: number) => void;
  onPreviousDate: () => void;
  onNextDate: () => void;
  onSelectDate: (dateKey: string) => void;
  onDownloadRecording: (r: Recording) => void;
  onLoadMoreRecordings: () => void;
  onRetryRecordings: () => void;
  onThumbnailError: () => void;
  onPlayLocal: (c: SavedClip) => void;
  onDeleteLocal: (c: SavedClip) => void;
  onRefreshStream: () => void;
}

/** Relógio isolado num componente próprio: só ELE re-renderiza a cada segundo,
 * evitando derrubar a superfície do player de vídeo (WebRTC "No surface"). */
function ClockBadge({ style, textStyle }: { style: any; textStyle: any }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const clock = new Date(now).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  return <View style={style}><Text style={textStyle}>{clock}</Text></View>;
}

export function LiveScreenRedesign(props: Props) {
  const { camera, topInset, streamUrl, whepUrl, posterUrl, hdUrl, hdWhepUrl, onRequestHd, onExitHd, detections,
    recordings, recordingsLoading, recordingDate, activePlayback, recordingActive, recordingBusy, ptzActive, ptzFeedback, canPtz,
    canPlayback, canDownload, myRecordings, notificationsMuted, onToggleNotifications, onBack, onSendPtz, onToggleRecording,
    audioLigado = false, onAudioLigadoChange,
    onSnapshot, onOpenPlayback, onClosePlayback, onSelectDate, onDownloadRecording, onPlayLocal, onDeleteLocal } = props;
  const { theme } = useTheme();
  const workflow = useCameraWorkflow();
  const s = makeStyles(theme);
  // Em paisagem a barra de navegação do Android ocupa uma lateral — os controles
  // da tela cheia respeitam os insets para não ficarem atrás dela.
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<'live' | 'rec'>('live');
  const [ptzOpen, setPtzOpen] = useState(false);
  const [muted, setMuted] = useState(!audioLigado);
  useEffect(() => { setMuted(!audioLigado); }, [audioLigado]);
  // null = ainda não sabemos (conectando/HLS); false = stream sem faixa de áudio.
  const [audioAvailable, setAudioAvailable] = useState<boolean | null>(null);
  const [status, setStatus] = useState<LiveStatus>('connecting');
  // Posição inteira (1 atualização/s) para o cursor da linha do tempo do dia.
  // Evita redesenhar a tela quatro vezes por segundo, frequência usada internamente
  // pelo player para preservar a barra suave do próprio clipe.
  const [playbackPosition, setPlaybackPosition] = useState(0);
  useEffect(() => { setPlaybackPosition(0); }, [activePlayback?.recording.id]);
  const [fullscreen, setFullscreen] = useState(false);
  const [fsSize, setFsSize] = useState({ width: 0, height: 0 });
  // Tela cheia gira para PAISAGEM (vídeo de câmera é horizontal); ao sair — ou
  // fechar a câmera — volta para retrato. Best-effort: emulador/aparelhos sem
  // sensor apenas ignoram.
  useEffect(() => {
    void ScreenOrientation.lockAsync(
      fullscreen ? ScreenOrientation.OrientationLock.LANDSCAPE : ScreenOrientation.OrientationLock.PORTRAIT_UP,
    ).catch(() => undefined);
    return () => {
      void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
    };
  }, [fullscreen]);
  const { hdMode, qualityLoading, qualityFailed, toggleHd, retryQuality } = useLiveQuality(camera.id, onRequestHd, onExitHd, audioLigado);
  const hdAvailable = !!hdWhepUrl || !!hdUrl;
  const hdActive = hdMode;
  useEffect(() => {
    if (qualityLoading) setStatus('connecting');
    else if (qualityFailed) setStatus('offline');
  }, [qualityLoading, qualityFailed]);
  // A capacidade do equipamento é diagnosticada pela API no momento do comando.
  // Aqui a regra é de AUTORIZAÇÃO: sem a permissão efetiva, não pode existir um
  // caminho visual para abrir ou operar o PTZ, nem na tela normal nem na cheia.
  const isPlaying = !!activePlayback;
  useEffect(() => {
    if (!canPtz || isPlaying) setPtzOpen(false);
  }, [canPtz, isPlaying]);

  // Aspecto REAL da câmera (igual ao app antigo): o container do vídeo tem a
  // MESMA proporção do stream, então `contain` preenche sem cortar e sem tarjas.
  // NUNCA usar 'cover' em câmera de segurança: cortar as laterais esconde parte
  // da cena do usuário — é falha de segurança, não escolha estética.
  const aspect = camera.detectedWidth && camera.detectedHeight && camera.detectedWidth > 0 && camera.detectedHeight > 0
    ? camera.detectedWidth / camera.detectedHeight
    : 16 / 9;

  const resLabel = hdMode ? (camera.detectedHeight ? `${camera.detectedHeight}p` : 'HD+') : 'Vídeo reduzido';
  const fpsLabel = hdMode && camera.detectedFps ? `${Math.round(camera.detectedFps)} fps` : null;

  // Elemento de vídeo compartilhado pelos dois layouts (normal e tela cheia).
  // Entrar/sair da tela cheia remonta o player (o stream reconecta em ~1s),
  // mesmo custo de trocar de câmera — aceitável e simples.
  const video = isPlaying ? (
    <PlaybackVideo
      uri={activePlayback!.url}
      posterUri={activePlayback!.recording.thumbnailUrl}
      recordingStartedAt={activePlayback!.recording.startedAt}
      onRetry={props.onRetryPlayback}
      onNaoDecodificou={props.onNaoDecodificou}
      onProgresso={(seconds) => {
        props.onProgressoPlayback(seconds);
        const wholeSecond = Math.max(0, Math.floor(seconds));
        setPlaybackPosition((current) => current === wholeSecond ? current : wholeSecond);
      }}
      initialPositionSeconds={activePlayback!.retomarEm ?? null}
      style={s.videoFill}
    />
  ) : qualityLoading || qualityFailed || (hdMode && !hdAvailable) ? (
    <View style={s.qualityLoading}>
      {qualityFailed ? (
        <>
          <Text style={s.qualityLoadingText}>Não foi possível abrir o vídeo em {hdMode ? 'HD+' : 'Economia'}.</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Tentar novamente" onPress={retryQuality}><Text style={s.qualityLoadingText}>Tentar novamente</Text></TouchableOpacity>
        </>
      ) : (
        <><ActivityIndicator color="#ffffff" /><Text style={s.qualityLoadingText}>Preparando vídeo em {hdMode ? 'HD+' : 'Economia'}…</Text></>
      )}
    </View>
  ) : (
    <LiveVideo
      // HD+ é o stream original. WHEP é prioritário; se o servidor confirmar
      // incompatibilidade de codec, HLS nativo toca esta mesma URL original.
      uri={hdActive ? hdUrl : streamUrl}
      whepUri={hdActive ? hdWhepUrl : whepUrl}
      webrtcOnly={hdActive}
      hlsOnConfirmedWhepIncompatibility={hdActive}
      posterUri={posterUrl}
      // IGUAL AO APP ANTIGO (LiveScreen): videoStyle = flex:1 (NÃO absoluteFill).
      // O wrapper interno do player força position:relative; com absoluteFill os
      // offsets são ignorados e o container colapsa p/ altura 0 → vídeo preto.
      // flex:1 preenche o pai (playerLive flex:1 / playerRec aspectRatio) de verdade.
      videoStyle={s.videoFill}
      muted={muted}
      // SEMPRE 'contain': campo de visão COMPLETO da câmera, sem cortar nada.
      contentFit="contain"
      emptyStyle={s.videoEmpty}
      posterStyle={StyleSheet.absoluteFill}
      emptyTitleStyle={s.videoEmptyTitle}
      emptyTextStyle={s.videoEmptyText}
      onStatusChange={setStatus}
      onAudioAvailable={setAudioAvailable}
      onNeedRefresh={hdActive ? onRequestHd : props.onRefreshStream}
    />
  );

  // ── Tela cheia (réplica da tela FULLSCREEN do mockup) ──
  if (fullscreen) {
    return (
      <View style={s.fsRoot} onLayout={(e) => setFsSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
        {video}
        {!isPlaying && fsSize.width > 0 ? (
          <DetectionOverlay
            detections={detections}
            containerWidth={fsSize.width}
            containerHeight={fsSize.height}
            fallbackWidth={camera.detectedWidth}
            fallbackHeight={camera.detectedHeight}
          />
        ) : null}
        <View style={[s.fsTop, { top: Math.max(topInset, insets.top) + 10, left: 16 + insets.left, right: 16 + insets.right }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1 }}>
            {!isPlaying ? (
              <View style={s.liveBadge}><View style={s.liveDot} /><Text style={s.liveText}>AO VIVO</Text></View>
            ) : null}
            <Text style={s.fsName} numberOfLines={1}>{camera.name}</Text>
          </View>
          <ClockBadge style={s.fsClock} textStyle={s.clockText} />
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Sair da tela cheia" style={s.fsClose} onPress={() => { setPtzOpen(false); setFullscreen(false); }} activeOpacity={0.8}>
            <Icon name="close" size={18} color="#fff" />
          </TouchableOpacity>
        </View>
        {!isPlaying ? <View style={[s.fsQualityBadge, { top: Math.max(topInset, insets.top) + 54, left: 16 + insets.left }]}><Text style={s.hdBadgeText}>{hdMode ? 'HD+' : 'Economia'}</Text></View> : null}
        {ptzOpen && canPtz && !isPlaying ? (
          <View style={s.fsPtzPad}>
            <PtzBtn s={s} theme={theme} icon="arrowUp" dir="Up" pos={{ top: 2, alignSelf: 'center' }} active={ptzActive === 'Up'} onPress={onSendPtz} disabled={!canPtz} />
            <PtzBtn s={s} theme={theme} icon="arrowDown" dir="Down" pos={{ bottom: 2, alignSelf: 'center' }} active={ptzActive === 'Down'} onPress={onSendPtz} disabled={!canPtz} />
            <PtzBtn s={s} theme={theme} icon="arrowLeft" dir="Left" pos={{ left: 2, top: '50%', marginTop: -21 }} active={ptzActive === 'Left'} onPress={onSendPtz} disabled={!canPtz} />
            <PtzBtn s={s} theme={theme} icon="arrowRight" dir="Right" pos={{ right: 2, top: '50%', marginTop: -21 }} active={ptzActive === 'Right'} onPress={onSendPtz} disabled={!canPtz} />
            <View style={s.joyHome}><Icon name="aperture" size={16} color={theme.accent} /></View>
          </View>
        ) : null}
        {!isPlaying ? (
          <View style={[s.fsBottom, { bottom: 40 + insets.bottom, left: insets.left, right: insets.right }]}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={muted ? 'Ouvir áudio da câmera' : 'Desligar áudio da câmera'} style={[s.fsBtn, !muted && audioAvailable !== false && s.fsBtnOn]} disabled={camera.audioEnabled === false || audioAvailable === false} onPress={() => { const querSom = muted; setMuted(!querSom); onAudioLigadoChange?.(querSom); }} activeOpacity={0.8}>
              <Icon name="volume" size={20} color={audioAvailable === false ? 'rgba(255,255,255,0.4)' : '#fff'} />
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={props.snapshotBusy ? 'Capturando foto' : 'Tirar foto'} style={[s.fsBtn, props.snapshotBusy && { opacity: 0.55 }]} disabled={props.snapshotBusy} onPress={() => onSnapshot(camera)} activeOpacity={0.8}>
              <Icon name="camera" size={20} color="#fff" />
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={recordingActive ? 'Parar gravação no aparelho' : 'Gravar no aparelho'} accessibilityState={{ selected: recordingActive }} style={[s.fsBtn, recordingActive && s.fsBtnRec]} onPress={() => onToggleRecording(camera)} activeOpacity={0.8}>
              <View style={[s.fsRecDot, recordingActive && { borderRadius: 4 }]} />
            </TouchableOpacity>
            {canPtz ? (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Controles PTZ" accessibilityState={{ expanded: ptzOpen }} style={[s.fsBtn, ptzOpen && s.fsBtnOn]} onPress={() => setPtzOpen((p) => !p)} activeOpacity={0.8}>
                <Icon name="crosshair" size={20} color="#fff" />
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={[s.root, { paddingTop: topInset }]}>
      {/* Header */}
      <View style={s.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={isPlaying ? 'Fechar reprodução' : 'Voltar para as câmeras'} style={s.backBtn} onPress={() => (isPlaying ? onClosePlayback() : onBack())} activeOpacity={0.8}>
          <Icon name="close" size={18} color={theme.text} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={s.name} numberOfLines={1}>{camera.name}</Text>
          <Text style={s.meta} numberOfLines={1}>{(camera.group?.name ?? 'Câmera')} · {resLabel}{fpsLabel ? ` · ${fpsLabel}` : ''}</Text>
        </View>
        {camera.canSelfManage === true && workflow ? <TouchableOpacity accessibilityRole="button" accessibilityLabel="Editar câmera" disabled={recordingActive || recordingBusy} accessibilityState={{ disabled: recordingActive || recordingBusy }} onPress={() => workflow.editCamera(camera)} style={[s.backBtn, { opacity: recordingActive || recordingBusy ? 0.4 : 1 }]}><Icon name="edit" size={19} color={theme.text} /></TouchableOpacity> : null}
        {isPlaying ? (
          <View style={s.dateBadge}><Text style={s.dateText}>{new Date(activePlayback!.recording.startedAt).toLocaleDateString('pt-BR')}</Text></View>
        ) : (
          /* "AO VIVO" só quando a câmera está DE FATO online: o selo era fixo
             e continuava vermelho com a câmera offline — a pílula sobre o vídeo
             já dizia "Offline", dois avisos contraditórios na mesma tela. */
          isOnlineStatus(camera.status)
            ? <View style={s.liveBadge}><View style={s.liveDot} /><Text style={s.liveText}>AO VIVO</Text></View>
            : <View style={s.dateBadge}><Text style={s.dateText}>Offline</Text></View>
        )}
      </View>

      {/* Player: no Ao vivo PREENCHE todo o espaço (como o app antigo); nas
          Gravações fica compacto no topo para a lista respirar. Flush, sem
          borda arredondada — vídeo de câmera ocupa a tela, sem moldura. */}
      <View style={[mode === 'live' ? s.playerLive : s.playerRec, { aspectRatio: aspect }]}>
        {video}
        {!isPlaying ? (
          <>
            <ClockBadge style={s.clockBadge} textStyle={s.clockText} />
            {recordingActive ? (
              <View style={s.recBadge}><View style={s.recDot} /><Text style={s.recText}>REC</Text></View>
            ) : null}
            <View style={[s.hdBadge, recordingActive && s.hdBadgeWithRecording]}><Text style={s.hdBadgeText}>{hdMode ? 'HD+' : 'Economia'}</Text></View>
            {status !== 'live' ? (
              <View style={s.statusPill}><Text style={s.statusText}>{status === 'connecting' ? 'Conectando…' : status === 'reconnecting' ? 'Reconectando…' : status === 'offline' ? (hdMode ? 'Vídeo indisponível' : 'Offline') : ''}</Text></View>
            ) : null}
          </>
        ) : null}
      </View>

      {/* Segmented Ao vivo / Gravações */}
      <View style={s.segmented}>
        <TouchableOpacity accessibilityRole="tab" accessibilityState={{ selected: mode === 'live' }} accessibilityLabel="Ao vivo" style={[s.segBtn, mode === 'live' && s.segOn]} onPress={() => { setMode('live'); if (isPlaying) onClosePlayback(); }}>
          <Text style={[s.segText, mode === 'live' && s.segTextOn]}>Ao vivo</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="tab" accessibilityState={{ selected: mode === 'rec' }} accessibilityLabel="Gravações" style={[s.segBtn, mode === 'rec' && s.segOn]} onPress={() => setMode('rec')}>
          <Text style={[s.segText, mode === 'rec' && s.segTextOn]}>Gravações</Text>
        </TouchableOpacity>
      </View>

      {mode === 'live' ? (
        <View style={{ flex: 1, paddingBottom: 10 + insets.bottom }}>
          {/* Barra de ações */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.actionsRow} contentContainerStyle={s.actions}>
            <ActionBtn s={s} theme={theme} icon="volume" label={audioAvailable === false ? 'Sem áudio' : muted ? 'Ouvir' : 'Som ligado'} active={!muted && audioAvailable !== false} disabled={camera.audioEnabled === false || audioAvailable === false} onPress={() => { const querSom = muted; setMuted(!querSom); onAudioLigadoChange?.(querSom); }} />
            <ActionBtn s={s} theme={theme} icon="camera" label={props.snapshotBusy ? 'Capturando…' : 'Capturar'} disabled={props.snapshotBusy} onPress={() => onSnapshot(camera)} />
            <ActionBtn s={s} theme={theme} icon={recordingActive ? 'pause' : 'aperture'} label={props.recordingBusy ? (recordingActive ? 'Salvando…' : 'Preparando…') : recordingActive ? 'Parar clipe' : 'Clipe no celular'} active={recordingActive} danger={recordingActive} disabled={props.recordingBusy} onPress={() => onToggleRecording(camera)} />
            {props.onToggleSystemRecording && <ActionBtn s={s} theme={theme} icon="server" label={props.systemRecordingActive ? 'Parar manual' : 'Sistema: até 10 min'} active={props.systemRecordingActive} disabled={props.systemRecordingBusy} onPress={() => props.onToggleSystemRecording?.(camera)} />}
            <ActionBtn s={s} theme={theme} icon="bell" label={notificationsMuted ? 'Silenciada' : 'Notificar'} active={!notificationsMuted} onPress={() => onToggleNotifications(camera)} />
            <ActionBtn s={s} theme={theme} icon="maximize" label={hdMode ? 'HD+' : 'Economia'} hint={hdMode ? 'Toque para economizar dados' : 'Toque para usar HD+'} active={hdMode} onPress={toggleHd} />
            {canPtz ? (
              <ActionBtn s={s} theme={theme} icon="crosshair" label="PTZ" active={ptzOpen} onPress={() => setPtzOpen((open) => !open)} />
            ) : null}
            <ActionBtn s={s} theme={theme} icon="expand" label="Tela" onPress={() => setFullscreen(true)} />
          </ScrollView>

          {/* Pad PTZ */}
          {ptzOpen && canPtz ? (
            <>
              {/* Reserva sempre a mesma altura: o texto não pode deslocar o pad enquanto o comando está em curso. */}
              <View style={s.ptzFeedbackSlot}>
                {ptzFeedback ? (
                  <View style={s.ptzFeedback}>
                    <Icon name="crosshair" size={14} color={theme.accent} />
                    <Text style={s.ptzFeedbackText}>{ptzLabel(ptzFeedback)}</Text>
                  </View>
                ) : null}
              </View>
              <View style={s.ptzPanel}>
                <View style={s.joystick}>
                  <PtzBtn s={s} theme={theme} icon="arrowUp" dir="Up" pos={{ top: 6, alignSelf: 'center' }} active={ptzActive === 'Up'} onPress={onSendPtz} />
                  <PtzBtn s={s} theme={theme} icon="arrowDown" dir="Down" pos={{ bottom: 6, alignSelf: 'center' }} active={ptzActive === 'Down'} onPress={onSendPtz} />
                  <PtzBtn s={s} theme={theme} icon="arrowLeft" dir="Left" pos={{ left: 6, top: '50%', marginTop: -21 }} active={ptzActive === 'Left'} onPress={onSendPtz} />
                  <PtzBtn s={s} theme={theme} icon="arrowRight" dir="Right" pos={{ right: 6, top: '50%', marginTop: -21 }} active={ptzActive === 'Right'} onPress={onSendPtz} />
                  <View style={s.joyHome}><Icon name="aperture" size={18} color={theme.accent} /></View>
                </View>
                <View style={s.zoomCol}>
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="Aumentar zoom" style={s.zoomBtn} onPress={() => onSendPtz('ZoomIn')}><Icon name="plus" size={20} color={theme.text} /></TouchableOpacity>
                  <Text style={s.zoomLabel}>Zoom</Text>
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="Diminuir zoom" style={s.zoomBtn} onPress={() => onSendPtz('ZoomOut')}><Icon name="minus" size={20} color={theme.text} /></TouchableOpacity>
                </View>
              </View>
            </>
          ) : null}

          {/* Espaço restante preenchido com CONTEÚDO ÚTIL (como o painel inferior
              do app antigo): as gravações do dia desta câmera, prontas p/ tocar.
              Assim o vídeo nunca precisa ser cortado só para "encher a tela". */}
          {!ptzOpen ? (
            <View style={s.liveRecs}>
              <View style={s.liveRecsHead}>
                <Text style={s.liveRecsTitle}>Gravações de hoje</Text>
                {recordings.length ? (
                  <TouchableOpacity onPress={() => setMode('rec')} activeOpacity={0.7}>
                    <Text style={s.liveRecsLink}>Ver todas</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              {recordingsLoading ? (
                <Text style={s.empty}>Carregando…</Text>
              ) : recordings.length === 0 ? (
                <View style={s.liveRecsEmpty}>
                  <Icon name="clock" size={20} color={theme.textMuted} />
                  <Text style={s.emptyBoxText}>Nenhuma gravação hoje</Text>
                  <Text style={s.emptyBoxSub}>As gravações desta câmera aparecem aqui.</Text>
                </View>
              ) : (
                <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 9, paddingBottom: 8 }}>
                  {recordings.slice(0, 12).map((r) => (
                    <TouchableOpacity key={r.id} style={s.recRow} activeOpacity={0.85} disabled={!canPlayback} onPress={() => { setMode('rec'); onOpenPlayback(r); }}>
                      <View style={s.recThumb}>
                        {r.thumbnailUrl ? <Image source={{ uri: r.thumbnailUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={props.onThumbnailError} /> : <View style={[StyleSheet.absoluteFill, s.recThumbEmpty]}><Icon name="play" size={14} color={theme.textMuted} /></View>}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={s.recRowTitle}>{new Date(r.startedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}{r.endedAt ? ` – ${new Date(r.endedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}</Text>
                        <Text style={s.recRowSub}>{(r.triggerMode ?? '').toLowerCase() === 'motion' ? 'Movimento' : 'Contínua'}{r.durationSeconds ? ` · ${Math.round(r.durationSeconds)}s` : ''}</Text>
                      </View>
                      <Icon name="play" size={18} color={theme.accent} />
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              )}
            </View>
          ) : null}
        </View>
      ) : (
        <RecMode
          s={s} theme={theme}
          recordings={recordings} recordingsLoading={recordingsLoading} recordingDate={recordingDate}
          recordingsLoadingMore={props.recordingsLoadingMore} recordingsError={props.recordingsError}
          recordingsTotal={props.recordingsTotal} downloadingIds={props.downloadingIds}
          myRecordings={myRecordings} activePlayback={activePlayback}
          playbackPosition={playbackPosition}
          canPlayback={canPlayback} canDownload={canDownload}
          onOpenPlayback={onOpenPlayback} onSelectDate={onSelectDate}
          onPreviousDate={props.onPreviousDate} onNextDate={props.onNextDate}
          onDownloadRecording={onDownloadRecording} onLoadMoreRecordings={props.onLoadMoreRecordings}
          onRetryRecordings={props.onRetryRecordings} onThumbnailError={props.onThumbnailError}
          onPlayLocal={onPlayLocal} onDeleteLocal={onDeleteLocal}
        />
      )}
    </View>
  );
}

/** Modo "Gravações" (réplica do modeRec do mockup): fonte Servidor/Neste aparelho,
 * chips de data, linha do tempo 24h, download do trecho, e clipes locais. */
function RecMode({ s, theme, recordings, recordingsLoading, recordingsLoadingMore, recordingsError, recordingsTotal,
  downloadingIds, recordingDate, myRecordings, activePlayback, playbackPosition,
  canPlayback, canDownload, onOpenPlayback, onSelectDate, onPreviousDate, onNextDate, onDownloadRecording, onLoadMoreRecordings,
  onRetryRecordings, onThumbnailError, onPlayLocal, onDeleteLocal }: {
  s: any; theme: any; recordings: Recording[]; recordingsLoading: boolean; recordingsLoadingMore: boolean;
  recordingsError: string | null; recordingsTotal: number; downloadingIds: string[]; recordingDate: string;
  myRecordings: SavedClip[]; activePlayback: { recording: Recording; url: string } | null; playbackPosition: number;
  canPlayback: boolean; canDownload: boolean;
  onOpenPlayback: (r: Recording, initialPositionSeconds?: number) => void; onSelectDate: (d: string) => void;
  onPreviousDate: () => void; onNextDate: () => void;
  onDownloadRecording: (r: Recording) => void; onLoadMoreRecordings: () => void;
  onRetryRecordings: () => void; onThumbnailError: () => void;
  onPlayLocal: (c: SavedClip) => void; onDeleteLocal: (c: SavedClip) => void;
}) {
  const [source, setSource] = useState<'server' | 'local'>('server');
  const dateScrollRef = useRef<ScrollView>(null);
  const timelineScrollRef = useRef<ScrollView>(null);
  const chips = recentDateChips();

  // Segmentos da linha do tempo 24h a partir das gravações do dia.
  const segs = recordings.map((r) => {
    const st = new Date(r.startedAt);
    const startSec = st.getHours() * 3600 + st.getMinutes() * 60 + st.getSeconds();
    const durSec = r.durationSeconds && r.durationSeconds > 0
      ? r.durationSeconds
      : r.endedAt ? Math.max(1, (new Date(r.endedAt).getTime() - st.getTime()) / 1000) : 60;
    return {
      id: r.id,
      startSec,
      durSec,
      recording: r,
      left: Math.max(0, Math.min(100, (startSec / 86400) * 100)),
      width: Math.max(0.6, Math.min(100, (durSec / 86400) * 100)),
      motion: (r.triggerMode ?? '').toLowerCase() === 'motion',
    };
  });

  // Toque na linha do tempo: abre a gravação que COBRE aquele horário; se cair
  // num buraco, vai para a gravação mais próxima do ponto tocado.
  const seekTimeline = (x: number) => {
    if (!canPlayback || segs.length === 0) return;
    const daySec = Math.max(0, Math.min(1, x / TIMELINE_WIDTH)) * 86400;
    const hit = segs.find((sg) => daySec >= sg.startSec && daySec <= sg.startSec + Math.max(sg.durSec, 60));
    const nearest = hit ?? [...segs].sort((a, b) => {
      const da = Math.min(Math.abs(a.startSec - daySec), Math.abs(a.startSec + a.durSec - daySec));
      const db = Math.min(Math.abs(b.startSec - daySec), Math.abs(b.startSec + b.durSec - daySec));
      return da - db;
    })[0];
    if (nearest) {
      const maxOffset = Math.max(0, nearest.durSec - 0.25);
      const offset = Math.max(0, Math.min(maxOffset, daySec - nearest.startSec));
      onOpenPlayback(nearest.recording, offset);
    }
  };
  const isToday = recordingDate === localDateKey();
  const nowPct = isToday ? ((new Date().getHours() * 3600 + new Date().getMinutes() * 60) / 86400) * 100 : null;
  const activeDaySec = activePlayback
    ? (() => {
        const start = new Date(activePlayback.recording.startedAt);
        return Math.min(86400, start.getHours() * 3600 + start.getMinutes() * 60 + start.getSeconds() + playbackPosition);
      })()
    : null;

  // Ao abrir outro dia ou outro trecho, posiciona a régua perto do horário útil.
  // Depois o operador continua livre para arrastá-la sem auto-scroll brigando.
  useEffect(() => {
    const targetSec = activePlayback
      ? (() => { const d = new Date(activePlayback.recording.startedAt); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds(); })()
      : isToday ? new Date().getHours() * 3600 + new Date().getMinutes() * 60 : 12 * 3600;
    const targetX = (targetSec / 86400) * TIMELINE_WIDTH;
    const timer = setTimeout(() => timelineScrollRef.current?.scrollTo({ x: Math.max(0, targetX - 145), animated: false }), 0);
    return () => clearTimeout(timer);
  }, [recordingDate, activePlayback?.recording.id]);

  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40, paddingHorizontal: 14 }}>
      {/* Fonte: Servidor / Neste aparelho */}
      <View style={s.srcToggle}>
        <TouchableOpacity style={[s.srcBtn, source === 'server' && s.srcBtnOn]} activeOpacity={0.85} onPress={() => setSource('server')}>
          <Icon name="cloud" size={16} color={source === 'server' ? theme.accent : theme.textSub} />
          <Text style={[s.srcTitle, source === 'server' && { color: theme.accent }]}>Servidor</Text>
          <Text style={s.srcSub}>Gravação 24h na nuvem</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[s.srcBtn, source === 'local' && s.srcBtnOn]} activeOpacity={0.85} onPress={() => setSource('local')}>
          <Icon name="smartphone" size={16} color={source === 'local' ? theme.accent : theme.textSub} />
          <Text style={[s.srcTitle, source === 'local' && { color: theme.accent }]}>Neste aparelho</Text>
          <Text style={s.srcSub}>{myRecordings.length ? `${myRecordings.length} trecho${myRecordings.length > 1 ? 's' : ''} salvo${myRecordings.length > 1 ? 's' : ''}` : 'Nenhum trecho salvo'}</Text>
        </TouchableOpacity>
      </View>

      {source === 'server' ? (
        <>
          {/* Navegação por até 90 dias: setas para o dia vizinho e faixa
              horizontal para saltos maiores sem ficar preso em cinco datas. */}
          <View style={s.dateNavRow}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Dia anterior" style={s.dateArrow} onPress={onPreviousDate}><Icon name="chevronLeft" size={17} color={theme.text} /></TouchableOpacity>
            <View style={{ flex: 1, alignItems: 'center' }}>
              <Text style={s.selectedDate}>{new Date(`${recordingDate}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}</Text>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Próximo dia" accessibilityState={{ disabled: isToday }} disabled={isToday} style={[s.dateArrow, isToday && { opacity: 0.35 }]} onPress={onNextDate}><Icon name="chevronRight" size={17} color={theme.text} /></TouchableOpacity>
          </View>
          <ScrollView ref={dateScrollRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.dateChips} onContentSizeChange={() => dateScrollRef.current?.scrollToEnd({ animated: false })}>
            {chips.map((c) => {
              const on = c.key === recordingDate;
              return (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Selecionar ${c.key}`} accessibilityState={{ selected: on }} key={c.key} style={[s.dateChip, on && s.dateChipOn]} activeOpacity={0.85} onPress={() => onSelectDate(c.key)}>
                  <Text style={[s.dateChipDow, on && { color: theme.textOnAccent ?? '#fff' }]}>{c.dow}</Text>
                  <Text style={[s.dateChipNum, on && { color: theme.textOnAccent ?? '#fff' }]}>{c.num}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Linha do tempo de CFTV: régua horizontal detalhada. Em 24h espremidas
              na largura do celular, um minuto tinha menos de 1 px e era impossível
              escolher um instante. Agora cada hora tem largura útil e a régua pode
              ser arrastada como nos aplicativos de câmera dedicados. */}
          <View style={s.tlCard}>
            <View style={s.tlHead}>
              <Text style={s.tlTitle}>Linha do tempo</Text>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={s.tlLegend}><View style={[s.tlDot, { backgroundColor: 'rgba(62,139,255,0.75)' }]} /><Text style={s.tlLegendText}>Contínua</Text></View>
                <View style={s.tlLegend}><View style={[s.tlDot, { backgroundColor: theme.warning }]} /><Text style={s.tlLegendText}>Movimento</Text></View>
              </View>
            </View>
            <ScrollView ref={timelineScrollRef} horizontal showsHorizontalScrollIndicator={false} style={s.tlViewport}>
              <View style={{ width: TIMELINE_WIDTH }}>
                <View style={s.tlAxisDetailed} pointerEvents="none">
                  {Array.from({ length: 25 }, (_, hour) => (
                    <View key={hour} style={[s.tlHour, { left: Math.min(TIMELINE_WIDTH - 1, hour * TIMELINE_HOUR_WIDTH) }]}>
                      <Text style={s.tlAxisText}>{String(hour).padStart(2, '0')}h</Text>
                    </View>
                  ))}
                </View>
                <Pressable style={[s.tlTrack, { width: TIMELINE_WIDTH }]} onPress={(e) => seekTimeline(e.nativeEvent.locationX)}>
                  {Array.from({ length: 25 }, (_, hour) => <View key={hour} style={[s.tlGridLine, { left: Math.min(TIMELINE_WIDTH - 1, hour * TIMELINE_HOUR_WIDTH) }]} />)}
                  {segs.map((sg) => (
                    <View key={sg.id} style={[s.tlSeg, { left: (sg.startSec / 86400) * TIMELINE_WIDTH, width: Math.max(5, (sg.durSec / 86400) * TIMELINE_WIDTH), backgroundColor: sg.motion ? theme.warning : 'rgba(62,139,255,0.82)' }]} />
                  ))}
                  {activeDaySec != null ? <View style={[s.tlActiveMark, { left: (activeDaySec / 86400) * TIMELINE_WIDTH, backgroundColor: theme.accent }]} /> : null}
                  {nowPct != null ? <View style={[s.tlPlayhead, { left: (nowPct / 100) * TIMELINE_WIDTH }]} /> : null}
                </Pressable>
              </View>
            </ScrollView>
            <Text style={s.tlHint}>Arraste para navegar pelo dia e toque no horário desejado</Text>
          </View>

          {/* Baixar trecho atual */}
          {activePlayback && canDownload ? (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Baixar este trecho" style={s.downloadBtn} activeOpacity={0.85} onPress={() => onDownloadRecording(activePlayback.recording)}>
              <Icon name="download" size={17} color={theme.textSub} />
              <Text style={s.downloadText}>Baixar este trecho</Text>
            </TouchableOpacity>
          ) : null}

          {/* Lista de gravações do dia */}
          {recordingsError ? (
            <View style={s.errBox}>
              <Icon name="alert" size={18} color={theme.danger} />
              <Text style={s.errText} numberOfLines={2}>{recordingsError}</Text>
              <TouchableOpacity style={s.errRetry} activeOpacity={0.8} onPress={onRetryRecordings}>
                <Text style={s.errRetryText}>Tentar de novo</Text>
              </TouchableOpacity>
            </View>
          ) : recordingsLoading ? (
            <Text style={s.empty}>Carregando…</Text>
          ) : recordings.length === 0 ? (
            <View style={s.emptyBox}><Icon name="clock" size={22} color={theme.textMuted} /><Text style={s.emptyBoxText}>Nenhuma gravação neste dia.</Text></View>
          ) : (
            <View style={{ gap: 9, marginTop: 16 }}>
              {recordings.map((r) => {
                const downloading = downloadingIds.includes(r.id);
                return (
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Reproduzir gravação das ${new Date(r.startedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`} accessibilityState={{ disabled: !canPlayback }} key={r.id} style={s.recRow} activeOpacity={0.85} disabled={!canPlayback} onPress={() => onOpenPlayback(r)}>
                    <View style={s.recThumb}>
                      {r.thumbnailUrl ? <Image source={{ uri: r.thumbnailUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={onThumbnailError} /> : <View style={[StyleSheet.absoluteFill, s.recThumbEmpty]}><Icon name="play" size={14} color={theme.textMuted} /></View>}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.recRowTitle}>{new Date(r.startedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}{r.endedAt ? ` – ${new Date(r.endedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}</Text>
                      <Text style={s.recRowSub}>{(r.triggerMode ?? '').toLowerCase() === 'motion' ? 'Movimento' : 'Contínua'}{r.durationSeconds ? ` · ${Math.round(r.durationSeconds)}s` : ''}</Text>
                    </View>
                    {canDownload ? (
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel="Baixar gravação" accessibilityState={{ disabled: downloading, busy: downloading }} style={s.recDl} activeOpacity={0.8} disabled={downloading} onPress={(event) => { event.stopPropagation(); onDownloadRecording(r); }} hitSlop={6}>
                        <Icon name="download" size={16} color={downloading ? theme.textMuted : theme.textSub} />
                      </TouchableOpacity>
                    ) : null}
                    <Icon name="play" size={18} color={theme.accent} />
                  </TouchableOpacity>
                );
              })}
              {recordings.length < recordingsTotal ? (
                <TouchableOpacity style={s.loadMore} activeOpacity={0.85} disabled={recordingsLoadingMore} onPress={onLoadMoreRecordings}>
                  <Text style={s.loadMoreText}>{recordingsLoadingMore ? 'Carregando…' : `Carregar mais (${recordings.length} de ${recordingsTotal})`}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          )}
        </>
      ) : (
        <>
          <View style={s.localBanner}>
            <Icon name="info" size={16} color={theme.accent} />
            <Text style={s.localBannerText}>Trechos gravados pelo app direto no seu celular. Ficam salvos mesmo sem internet.</Text>
          </View>
          {myRecordings.length === 0 ? (
            <View style={s.emptyBox}><Icon name="smartphone" size={22} color={theme.textMuted} /><Text style={s.emptyBoxText}>Nenhuma gravação local</Text><Text style={s.emptyBoxSub}>Use “Gravar” na tela ao vivo para salvar trechos aqui.</Text></View>
          ) : (
            <View style={{ gap: 10 }}>
              {myRecordings.map((c) => (
                <View key={c.id} style={s.recRow}>
                  <TouchableOpacity style={s.localThumb} activeOpacity={0.85} onPress={() => onPlayLocal(c)}>
                    {c.thumbnailUri ? <Image source={{ uri: c.thumbnailUri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <View style={[StyleSheet.absoluteFill, s.recThumbEmpty]} />}
                    <View style={s.localPlayBadge}><Icon name="play" size={12} color="#0A0D13" /></View>
                  </TouchableOpacity>
                  <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.85} onPress={() => onPlayLocal(c)}>
                    <Text style={s.recRowTitle} numberOfLines={1}>{c.cameraName}</Text>
                    <Text style={s.localDate}>{new Date(c.createdAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })}</Text>
                    <Text style={s.recRowSub}>{new Date(c.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={s.localDelBtn}
                    activeOpacity={0.8}
                    onPress={() => { void Sharing.shareAsync(c.uri, { mimeType: 'video/mp4', dialogTitle: c.cameraName }).catch(() => undefined); }}
                  >
                    <Icon name="share" size={15} color={theme.accent} />
                  </TouchableOpacity>
                  <TouchableOpacity style={s.localDelBtn} activeOpacity={0.8} onPress={() => onDeleteLocal(c)}>
                    <Icon name="trash" size={15} color={theme.danger} />
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}

/** Últimos 90 dias, do mais antigo até hoje. */
function recentDateChips(): Array<{ key: string; dow: string; num: string }> {
  const base = new Date(`${localDateKey()}T12:00:00`);
  const out: Array<{ key: string; dow: string; num: string }> = [];
  for (let i = 89; i >= 0; i--) {
    const d = new Date(base);
    d.setDate(d.getDate() - i);
    out.push({
      key: d.toLocaleDateString('en-CA'),
      dow: d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '').toUpperCase().slice(0, 3),
      num: String(d.getDate()).padStart(2, '0'),
    });
  }
  return out;
}

function ActionBtn({ s, theme, icon, label, hint, active, danger, disabled, onPress }: { s: any; theme: any; icon: IconName; label: string; hint?: string; active?: boolean; danger?: boolean; disabled?: boolean; onPress: () => void }) {
  const color = danger ? theme.danger : active ? theme.accent : theme.text;
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ selected: active, disabled: !!disabled }} style={[s.actionBtn, active && { backgroundColor: theme.accentBg, borderColor: theme.accent }, disabled && { opacity: 0.4 }]} disabled={disabled} onPress={onPress} activeOpacity={0.8}>
      <Icon name={icon} size={20} color={color} />
      <Text style={[s.actionLabel, { color: active ? theme.accent : theme.textSub }]}>{label}</Text>
    </TouchableOpacity>
  );
}

function PtzBtn({ s, theme, icon, dir, pos, active, onPress, disabled }: { s: any; theme: any; icon: IconName; dir: Direction; pos: any; active?: boolean; onPress: (d: Direction) => void; disabled?: boolean }) {
  const label: Record<Direction, string> = { Up: 'Mover para cima', Down: 'Mover para baixo', Left: 'Mover para a esquerda', Right: 'Mover para a direita', ZoomIn: 'Aumentar zoom', ZoomOut: 'Diminuir zoom' };
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={label[dir]} accessibilityState={{ disabled: !!disabled, selected: active }} style={[s.joyBtn, pos, active && { backgroundColor: theme.accent }]} disabled={disabled} onPress={() => onPress(dir)} activeOpacity={0.7}>
      <Icon name={icon} size={20} color={active ? '#fff' : theme.text} />
    </TouchableOpacity>
  );
}

function makeStyles(t: any) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12, marginTop: 6, paddingHorizontal: 14 },
    backBtn: { width: 36, height: 36, borderRadius: 12, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
    name: { fontFamily: TITLE, fontSize: 15, fontWeight: '700', color: t.text },
    meta: { fontFamily: MONO, fontSize: 10.5, color: t.textSub, marginTop: 1 },
    liveBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(214,55,48,0.95)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
    liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' },
    liveText: { color: '#fff', fontFamily: UI, fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
    dateBadge: { backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999 },
    dateText: { fontFamily: MONO, fontSize: 11, color: t.text },

    playerLive: { width: '100%', backgroundColor: '#05080e' },
    playerRec: { width: '100%', backgroundColor: '#05080e' },
    videoFill: { flex: 1, backgroundColor: '#000' },
    videoEmpty: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0b0f16' },
    qualityLoading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: '#0b0f16' },
    qualityLoadingText: { color: 'rgba(255,255,255,0.82)', fontFamily: UI, fontSize: 13, fontWeight: '600' },
    videoEmptyTitle: { fontFamily: TITLE, fontSize: 15, fontWeight: '700', color: '#e8ecf3', marginTop: 8 },
    videoEmptyText: { fontFamily: UI, fontSize: 12.5, color: '#8b95a6', marginTop: 4, textAlign: 'center', paddingHorizontal: 20 },
    clockBadge: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(5,8,14,0.55)', paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8 },
    clockText: { color: 'rgba(255,255,255,0.92)', fontFamily: MONO, fontSize: 11 },
    recBadge: { position: 'absolute', top: 10, left: 10, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(214,55,48,0.95)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
    recDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' },
    recText: { color: '#fff', fontFamily: UI, fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },
    statusPill: { position: 'absolute', bottom: 10, alignSelf: 'center', backgroundColor: 'rgba(5,8,14,0.7)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
    statusText: { color: '#fff', fontFamily: UI, fontSize: 12, fontWeight: '600' },
    hdBadge: { position: 'absolute', top: 10, left: 10, backgroundColor: 'rgba(5,8,14,0.66)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7 },
    hdBadgeWithRecording: { top: 42 },
    hdBadgeText: { color: '#fff', fontFamily: MONO, fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },

    // Tela cheia (mockup FULLSCREEN)
    fsRoot: { flex: 1, backgroundColor: '#000' },
    fsTop: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 8 },
    fsName: { color: '#fff', fontFamily: TITLE, fontSize: 15, fontWeight: '700', flexShrink: 1 },
    fsClock: { backgroundColor: 'rgba(4,7,13,0.5)', paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8 },
    fsQualityBadge: { position: 'absolute', backgroundColor: 'rgba(4,7,13,0.58)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7 },
    fsClose: { width: 36, height: 36, borderRadius: 11, backgroundColor: 'rgba(4,7,13,0.5)', alignItems: 'center', justifyContent: 'center' },
    fsBottom: { position: 'absolute', left: 0, right: 0, bottom: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 },
    fsBtn: { width: 50, height: 50, borderRadius: 16, backgroundColor: 'rgba(8,12,20,0.5)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' },
    fsBtnOn: { backgroundColor: 'rgba(62,139,255,0.55)' },
    fsBtnRec: { backgroundColor: 'rgba(214,55,48,0.4)' },
    fsRecDot: { width: 17, height: 17, borderRadius: 9, backgroundColor: '#F05B52' },
    fsPtzPad: { position: 'absolute', left: 20, top: '50%', marginTop: -59, width: 118, height: 118, borderRadius: 59, backgroundColor: 'rgba(8,12,20,0.5)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)' },

    liveRecs: { flex: 1, paddingHorizontal: 14, marginTop: 14 },
    liveRecsHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
    liveRecsTitle: { fontFamily: TITLE, fontSize: 15, fontWeight: '700', color: t.text },
    liveRecsLink: { fontFamily: UI, fontSize: 13, fontWeight: '600', color: t.accent },
    liveRecsEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 7, paddingBottom: 20 },
    ptzFeedbackSlot: { height: 43, marginTop: 12, alignItems: 'center', justifyContent: 'center' },
    ptzFeedback: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, alignSelf: 'center', backgroundColor: t.accentBg, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 7 },
    ptzFeedbackText: { fontFamily: UI, fontSize: 12.5, fontWeight: '600', color: t.accent },

    segmented: { flexDirection: 'row', backgroundColor: t.surfaceAlt, borderRadius: 13, padding: 4, marginVertical: 12, marginHorizontal: 14 },
    segBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 9, borderRadius: 10 },
    segOn: { backgroundColor: t.accent },
    segText: { fontFamily: UI, fontSize: 12.5, fontWeight: '700', color: t.textSub },
    segTextOn: { color: '#fff' },

    // flexGrow:0 — sem isso o ScrollView horizontal ESTICA na vertical dentro do
    // container flex-column e empurra o conteúdo de baixo, criando um buraco.
    actionsRow: { flexGrow: 0 },
    actions: { gap: 9, paddingHorizontal: 14, paddingVertical: 2 },
    actionBtn: { width: 66, height: 62, borderRadius: 19, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center', gap: 5 },
    actionLabel: { fontFamily: MONO, fontSize: 9, fontWeight: '500' },

    ptzPanel: { flexDirection: 'row', gap: 16, alignItems: 'center', justifyContent: 'center' },
    joystick: { width: 150, height: 150, borderRadius: 75, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, position: 'relative' },
    joyBtn: { position: 'absolute', width: 42, height: 42, borderRadius: 21, backgroundColor: t.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
    joyHome: { position: 'absolute', top: '50%', left: '50%', width: 44, height: 44, borderRadius: 22, marginLeft: -22, marginTop: -22, backgroundColor: t.accentBg, alignItems: 'center', justifyContent: 'center' },
    zoomCol: { alignItems: 'center', gap: 8 },
    zoomBtn: { width: 52, height: 52, borderRadius: 16, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
    zoomLabel: { fontFamily: MONO, fontSize: 10, color: t.textSub },

    // Fonte Servidor / Neste aparelho
    srcToggle: { flexDirection: 'row', gap: 4, backgroundColor: t.surfaceAlt, borderWidth: 1, borderColor: t.border, borderRadius: 14, padding: 4, marginBottom: 16 },
    srcBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, paddingVertical: 8, borderRadius: 11 },
    srcBtnOn: { backgroundColor: t.surface, borderWidth: 1, borderColor: t.border },
    srcTitle: { fontFamily: UI, fontSize: 12.5, fontWeight: '700', color: t.textSub },
    srcSub: { fontFamily: UI, fontSize: 9.5, color: t.textMuted, fontWeight: '500' },

    // Chips de data
    dateNavRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
    dateArrow: { width: 42, height: 42, borderRadius: 13, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center' },
    selectedDate: { fontFamily: UI, fontSize: 12.5, lineHeight: 17, fontWeight: '700', color: t.text, textAlign: 'center', textTransform: 'capitalize' },
    dateChips: { flexDirection: 'row', gap: 8, marginBottom: 14, paddingHorizontal: 1 },
    dateChip: { width: 58, alignItems: 'center', paddingVertical: 9, borderRadius: 14, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border },
    dateChipOn: { backgroundColor: t.accent, borderColor: t.accent },
    dateChipDow: { fontFamily: UI, fontSize: 10, fontWeight: '700', letterSpacing: 0.5, color: t.textSub },
    dateChipNum: { fontFamily: TITLE, fontSize: 16, fontWeight: '700', color: t.text, marginTop: 1 },

    // Linha do tempo 24h
    tlCard: { backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, borderRadius: 18, padding: 14 },
    tlHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
    tlTitle: { fontFamily: TITLE, fontSize: 13, fontWeight: '700', color: t.text },
    tlLegend: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    tlDot: { width: 8, height: 8, borderRadius: 3 },
    tlLegendText: { fontFamily: UI, fontSize: 10.5, fontWeight: '600', color: t.textSub },
    tlViewport: { marginHorizontal: -4 },
    tlAxisDetailed: { position: 'relative', height: 24 },
    tlHour: { position: 'absolute', top: 0, width: 42, marginLeft: -2 },
    tlTrack: { position: 'relative', height: 48, borderRadius: 10, backgroundColor: t.surfaceAlt, overflow: 'hidden' },
    tlGridLine: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: t.border },
    tlSeg: { position: 'absolute', top: 8, bottom: 8, borderRadius: 5 },
    tlPlayhead: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: t.danger },
    tlActiveMark: { position: 'absolute', top: -2, bottom: -2, width: 3, marginLeft: -1.5, borderRadius: 2, zIndex: 4 },
    tlHint: { fontFamily: UI, fontSize: 10.5, color: t.textMuted, textAlign: 'center', marginTop: 8 },
    tlAxisText: { fontFamily: MONO, fontSize: 9.5, fontWeight: '500', color: t.textMuted },

    downloadBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, marginTop: 16, height: 48, borderRadius: 15, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border },
    downloadText: { fontFamily: UI, fontSize: 13.5, fontWeight: '600', color: t.textSub },

    // Clipes locais
    localBanner: { flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: t.accentBg, borderWidth: 1, borderColor: t.accent, borderRadius: 14, padding: 12, marginBottom: 14 },
    localBannerText: { flex: 1, fontFamily: UI, fontSize: 12, fontWeight: '500', color: t.textSub, lineHeight: 17 },
    localThumb: { width: 92, height: 60, borderRadius: 12, overflow: 'hidden', backgroundColor: '#0d1118' },
    localPlayBadge: { position: 'absolute', top: '50%', left: '50%', width: 26, height: 26, marginLeft: -13, marginTop: -13, borderRadius: 13, backgroundColor: 'rgba(255,255,255,0.92)', alignItems: 'center', justifyContent: 'center' },
    localDelBtn: { width: 34, height: 34, borderRadius: 10, backgroundColor: t.surfaceAlt, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' },

    recRow: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, borderRadius: 14, padding: 9 },
    recThumb: { width: 68, height: 46, borderRadius: 9, overflow: 'hidden', backgroundColor: '#0d1118' },
    recThumbEmpty: { alignItems: 'center', justifyContent: 'center', backgroundColor: t.surfaceAlt },
    recRowTitle: { fontFamily: MONO, fontSize: 13, fontWeight: '600', color: t.text },
    recRowSub: { fontFamily: UI, fontSize: 11.5, color: t.textSub, marginTop: 2 },
    localDate: { fontFamily: UI, fontSize: 12.5, fontWeight: '700', color: t.text, marginTop: 3, textTransform: 'capitalize' },
    recDl: { width: 32, height: 32, borderRadius: 10, backgroundColor: t.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
    loadMore: { height: 46, borderRadius: 14, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
    loadMoreText: { fontFamily: UI, fontSize: 13, fontWeight: '600', color: t.textSub },
    errBox: { marginTop: 16, borderRadius: 16, borderWidth: 1, borderColor: t.dangerBg, backgroundColor: t.dangerBg, alignItems: 'center', gap: 8, paddingVertical: 22, paddingHorizontal: 18 },
    errText: { fontFamily: UI, fontSize: 13, color: t.text, textAlign: 'center' },
    errRetry: { marginTop: 4, borderRadius: 999, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, paddingHorizontal: 16, paddingVertical: 8 },
    errRetryText: { fontFamily: UI, fontSize: 12.5, fontWeight: '700', color: t.text },

    empty: { fontFamily: UI, fontSize: 14, color: t.textMuted, textAlign: 'center', paddingVertical: 30 },
    emptyBox: { marginTop: 8, borderRadius: 16, borderWidth: 1, borderColor: t.border, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 40, paddingHorizontal: 20 },
    emptyBoxText: { fontFamily: UI, fontSize: 13.5, fontWeight: '600', color: t.textSub },
    emptyBoxSub: { fontFamily: UI, fontSize: 12, color: t.textMuted, textAlign: 'center' },
  });
}
