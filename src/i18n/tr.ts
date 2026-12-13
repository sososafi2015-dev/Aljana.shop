import { Language } from '../types';
import { PHRASES_PORTAL, PhraseEntry } from './phrasesPortal';
import { PHRASES_ADMIN } from './phrasesAdmin';
import { PHRASES_MASTER } from './phrasesMaster';
import { PHRASES_ES_1 } from './locales/phrases_es_1';
import { PHRASES_ES_2 } from './locales/phrases_es_2';
import { PHRASES_DE_1 } from './locales/phrases_de_1';
import { PHRASES_DE_2 } from './locales/phrases_de_2';
import { PHRASES_IT_1 } from './locales/phrases_it_1';
import { PHRASES_IT_2 } from './locales/phrases_it_2';
import { PHRASES_TR_1 } from './locales/phrases_tr_1';
import { PHRASES_TR_2 } from './locales/phrases_tr_2';
import { PHRASES_PT_1 } from './locales/phrases_pt_1';
import { PHRASES_PT_2 } from './locales/phrases_pt_2';
import { PHRASES_ZH_1 } from './locales/phrases_zh_1';
import { PHRASES_ZH_2 } from './locales/phrases_zh_2';
import { PHRASES_JA_1 } from './locales/phrases_ja_1';
import { PHRASES_JA_2 } from './locales/phrases_ja_2';
import { PHRASES_EXTRA_UI } from './locales/phrases_extra_ui';
import { PHRASES_DASHBOARD_ADMIN } from './locales/phrases_dashboard_admin';
import { PHRASES_DASHBOARD_OPS } from './locales/phrases_dashboard_ops';

export type FullPhraseEntry = PhraseEntry & Partial<Record<Language, string>>;

const MERGED_PHRASES: Record<string, FullPhraseEntry> = {
  ...PHRASES_PORTAL,
  ...PHRASES_ADMIN,
  ...PHRASES_MASTER,
};

const EXTRA_PHRASES_BY_EN: Partial<Record<Language, Record<string, string>>> = {
  es: { ...PHRASES_ES_1, ...PHRASES_ES_2 },
  de: { ...PHRASES_DE_1, ...PHRASES_DE_2 },
  it: { ...PHRASES_IT_1, ...PHRASES_IT_2 },
  tr: { ...PHRASES_TR_1, ...PHRASES_TR_2 },
  pt: { ...PHRASES_PT_1, ...PHRASES_PT_2 },
  zh: { ...PHRASES_ZH_1, ...PHRASES_ZH_2 },
  ja: { ...PHRASES_JA_1, ...PHRASES_JA_2 },
};

const AR_BY_EN: Record<string, string> = {};
for (const [ar, val] of Object.entries(MERGED_PHRASES)) {
  if (val.en && !AR_BY_EN[val.en]) {
    AR_BY_EN[val.en] = ar;
  }
}

/**
 * Registers additional translation entries at runtime or from modular dictionaries without overwriting existing curated keys.
 */
export function registerPhrases(entries: Record<string, FullPhraseEntry>) {
  for (const [ar, val] of Object.entries(entries)) {
    if (!MERGED_PHRASES[ar]) {
      MERGED_PHRASES[ar] = val;
    } else {
      MERGED_PHRASES[ar] = { ...val, ...MERGED_PHRASES[ar] };
    }
    if (val.en && !AR_BY_EN[val.en]) {
      AR_BY_EN[val.en] = ar;
    }
  }
}

registerPhrases(PHRASES_EXTRA_UI);
registerPhrases(PHRASES_DASHBOARD_ADMIN);
registerPhrases(PHRASES_DASHBOARD_OPS);

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`
  );
}

function pickFromEntry(entry: FullPhraseEntry, lang: Language): string {
  if (lang === 'fr') return entry.fr || entry.en;
  if (lang === 'en') return entry.en || entry.fr;
  const inline = entry[lang];
  if (inline) return inline;
  const byEn = EXTRA_PHRASES_BY_EN[lang]?.[entry.en];
  if (byEn) return byEn;
  return entry.en || entry.fr;
}

/**
 * Primary phrase translator across all 10 supported platform languages:
 * - When `lang === 'ar'`, returns Arabic (looking up by English key if an English key was passed).
 * - Otherwise looks up exact match -> normalized whitespace match -> English reverse lookup -> pattern fallback.
 */
export function tr(
  arText: string,
  lang: Language = 'ar',
  vars?: Record<string, string | number>
): string {
  if (!arText) return '';
  if (lang === 'ar') {
    const resolvedAr = AR_BY_EN[arText] || AR_BY_EN[arText.trim()] || arText;
    return interpolate(resolvedAr, vars);
  }

  const trimmed = arText.trim();
  const normalized = arText.replace(/\s+/g, ' ').trim();

  const entry =
    MERGED_PHRASES[arText] ||
    MERGED_PHRASES[trimmed] ||
    MERGED_PHRASES[normalized];

  if (entry) {
    const picked = pickFromEntry(entry, lang);
    if (picked) {
      return interpolate(picked, vars);
    }
  }

  // Direct lookup if caller passed an English key (e.g. tr('Close', lang))
  const directExtra = EXTRA_PHRASES_BY_EN[lang]?.[trimmed];
  if (directExtra) {
    return interpolate(directExtra, vars);
  }
  const reverseAr = AR_BY_EN[trimmed];
  if (reverseAr && MERGED_PHRASES[reverseAr]) {
    const picked = pickFromEntry(MERGED_PHRASES[reverseAr], lang);
    if (picked) {
      return interpolate(picked, vars);
    }
  }

  // Fallback to pattern-based translation for dynamic/template messages
  const dynamicResult = translateDynamicPattern(arText, lang);
  if (dynamicResult !== arText) {
    return interpolate(dynamicResult, vars);
  }

  return interpolate(arText, vars);
}

/**
 * Translates common dynamic / parameterized Arabic notifications, toasts, and server status messages across all 10 languages.
 */
export function translateDynamicPattern(text: string, lang: Language = 'ar'): string {
  if (!text || lang === 'ar') return text;

  const trimmed = text.trim();
  const direct = MERGED_PHRASES[trimmed];
  if (direct) {
    return pickFromEntry(direct, lang);
  }

  // Pattern 1: "تم إنشاء منصة «X» بحالة «في انتظار الدفع»..."
  let m = trimmed.match(/^تم إنشاء منصة «(.+?)» بحالة «في انتظار الدفع»/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `La plateforme « ${x} » a été créée avec le statut « En attente de paiement ». Veuillez régler les frais d’abonnement pour l’activer.`;
      case 'es': return `La plataforma «${x}» se creó con estado «Pendiente de Pago». Complete la cuota de suscripción para activarla.`;
      case 'de': return `Die Plattform „${x}“ wurde mit dem Status „Zahlung ausstehend“ erstellt. Bitte schließen Sie die Abonnementzahlung ab.`;
      case 'it': return `La piattaforma «${x}» è stata creata con stato «In attesa di pagamento». Completa il pagamento per attivarla.`;
      case 'tr': return `"${x}" platformu "Ödeme Bekliyor" durumuyla oluşturuldu. Etkinleştirmek için abonelik ödemesini tamamlayın.`;
      case 'pt': return `A plataforma «${x}» foi criada com estado «Pendente de Pagamento». Conclua o pagamento da subscrição para ativá-la.`;
      case 'zh': return `平台“${x}”已创建，当前状态为“等待付款”。请完成订阅付款以激活平台。`;
      case 'ja': return `プラットフォーム「${x}」は「支払い待ち」状態で作成されました。有効化するには契約料のお支払いを完了してください。`;
      default: return `Platform "${x}" has been created with "Pending Payment" status. Please complete the subscription payment to activate it.`;
    }
  }

  // Pattern 2: "تم إنشاء وتفعيل منصة «X» وحفظها بنجاح!"
  m = trimmed.match(/^تم إنشاء وتفعيل منصة «(.+?)»/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `La plateforme « ${x} » a été créée et activée avec succès !`;
      case 'es': return `¡La plataforma «${x}» se creó y activó con éxito!`;
      case 'de': return `Die Plattform „${x}“ wurde erfolgreich erstellt und aktiviert!`;
      case 'it': return `La piattaforma «${x}» è stata creata e attivata con successo!`;
      case 'tr': return `"${x}" platformu başarıyla oluşturuldu ve etkinleştirildi!`;
      case 'pt': return `A plataforma «${x}» foi criada e ativada com sucesso!`;
      case 'zh': return `平台“${x}”已成功创建并激活！`;
      case 'ja': return `プラットフォーム「${x}」が正常に作成・有効化されました！`;
      default: return `Platform "${x}" was created and activated successfully!`;
    }
  }

  // Pattern 3: "تم تسجيل الدخول بنجاح! جاري تحويلك لمنصة «X»"
  m = trimmed.match(/^تم تسجيل الدخول بنجاح! جاري تحويلك لمنصة «(.+?)»/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `Connexion réussie ! Redirection vers « ${x} »...`;
      case 'es': return `¡Inicio de sesión exitoso! Redirigiendo a «${x}»...`;
      case 'de': return `Anmeldung erfolgreich! Weiterleitung zu „${x}“...`;
      case 'it': return `Accesso riuscito! Reindirizzamento a «${x}»...`;
      case 'tr': return `Giriş başarılı! "${x}" platformuna yönlendiriliyorsunuz...`;
      case 'pt': return `Sessão iniciada com sucesso! A redirecionar para «${x}»...`;
      case 'zh': return `登录成功！正在跳转至“${x}”...`;
      case 'ja': return `ログインしました！「${x}」へ移動しています...`;
      default: return `Signed in successfully! Redirecting to "${x}"...`;
    }
  }

  // Pattern 4: "مرحباً بك يا X! تم توجيهك إلى لوحة إدارة منصة «Y» بنجاح."
  m = trimmed.match(/^مرحب[ااً] بك يا (.+?)! تم توجيهك إلى لوحة إدارة منصة «(.+?)»/);
  if (m) {
    const u = m[1], a = m[2];
    switch (lang) {
      case 'fr': return `Bienvenue ${u} ! Accès au panneau d’administration de « ${a} » réussi.`;
      case 'es': return `¡Bienvenido, ${u}! Redirigido al panel administrativo de «${a}».`;
      case 'de': return `Willkommen, ${u}! Weitergeleitet zum Admin-Dashboard von „${a}“.`;
      case 'it': return `Benvenuto ${u}! Reindirizzato alla dashboard amministrativa di «${a}».`;
      case 'tr': return `Hoş geldiniz ${u}! "${a}" yönetim paneline yönlendirildiniz.`;
      case 'pt': return `Bem-vindo, ${u}! Redirecionado para o painel administrativo de «${a}».`;
      case 'zh': return `欢迎 ${u}！已成功进入“${a}”管理后台。`;
      case 'ja': return `ようこそ ${u} さん！「${a}」の管理ダッシュボードへ移動しました。`;
      default: return `Welcome ${u}! Redirected to the admin dashboard of "${a}".`;
    }
  }

  // Pattern 5: "مرحبًا بك يا X! تم توجيهك إلى الواجهة العامة لـ «Y»."
  m = trimmed.match(/^مرحب[ااً] بك يا (.+?)! تم توجيهك إلى الواجهة العامة لـ «(.+?)»/);
  if (m) {
    const u = m[1], a = m[2];
    switch (lang) {
      case 'fr': return `Bienvenue ${u} ! Redirection vers l’espace public de « ${a} ».`;
      case 'es': return `¡Bienvenido, ${u}! Redirigido al portal público de «${a}».`;
      case 'de': return `Willkommen, ${u}! Weitergeleitet zum öffentlichen Portal von „${a}“.`;
      case 'it': return `Benvenuto ${u}! Reindirizzato al portale pubblico di «${a}».`;
      case 'tr': return `Hoş geldiniz ${u}! "${a}" genel portalına yönlendirildiniz.`;
      case 'pt': return `Bem-vindo, ${u}! Redirecionado para o portal público de «${a}».`;
      case 'zh': return `欢迎 ${u}！已跳转至“${a}”公共门户。`;
      case 'ja': return `ようこそ ${u} さん！「${a}」の公開ポータルへ移動しました。`;
      default: return `Welcome ${u}! Redirected to the public portal of "${a}".`;
    }
  }

  // Pattern 6: "تم الدخول إلى لوحة تحكم «X» بصلاحيات الأدمن الرئيسي بنجاح."
  m = trimmed.match(/^تم الدخول إلى لوحة تحكم «(.+?)»/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `Accès au tableau de bord de « ${x} » avec privilèges Super Admin.`;
      case 'es': return `Acceso al panel de «${x}» con privilegios de Admin Principal.`;
      case 'de': return `Zugriff auf das Dashboard von „${x}“ mit Haupt-Admin-Rechten.`;
      case 'it': return `Accesso alla dashboard di «${x}» con privilegi di Admin Principale.`;
      case 'tr': return `"${x}" kontrol paneline Ana Yönetici yetkileriyle girildi.`;
      case 'pt': return `Acesso ao painel de «${x}» com privilégios de Admin Principal.`;
      case 'zh': return `已使用平台主管理员权限进入“${x}”控制面板。`;
      case 'ja': return `マスター管理者権限で「${x}」の管理ダッシュボードに入りました。`;
      default: return `Entered "${x}" admin dashboard with Master Admin privileges.`;
    }
  }

  // Pattern 7: "منصة «X» في حالة «في انتظار الدفع»..."
  m = trimmed.match(/^منصة «(.+?)» في حالة «في انتظار الدفع»/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `La plateforme « ${x} » est en attente de paiement. Veuillez régler l’abonnement requis.`;
      case 'es': return `La plataforma «${x}» está pendiente de pago. Complete la cuota de suscripción requerida.`;
      case 'de': return `Die Plattform „${x}“ wartet auf Zahlung. Bitte begleichen Sie die erforderliche Abonnementgebühr.`;
      case 'it': return `La piattaforma «${x}» è in attesa di pagamento. Completa la quota di abbonamento richiesta.`;
      case 'tr': return `"${x}" platformu ödeme bekliyor. Lütfen gerekli abonelik ücretini tamamlayın.`;
      case 'pt': return `A plataforma «${x}» está pendente de pagamento. Conclua a taxa de subscrição obrigatória.`;
      case 'zh': return `平台“${x}”处于“等待付款”状态，请支付所需订阅费用。`;
      case 'ja': return `プラットフォーム「${x}」は支払い待ちです。必要な契約料をお支払いください。`;
      default: return `Platform "${x}" is pending payment. Please complete the required subscription fee.`;
    }
  }

  // Pattern 8: "منصة «X» في حالة «في انتظار التفعيل»..."
  m = trimmed.match(/^منصة «(.+?)» في حالة «في انتظار التفعيل»/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `La plateforme « ${x} » est en attente d’activation après vérification du paiement.`;
      case 'es': return `La plataforma «${x}» está pendiente de activación tras la verificación del pago.`;
      case 'de': return `Die Plattform „${x}“ wartet nach Zahlungsprüfung auf Aktivierung.`;
      case 'it': return `La piattaforma «${x}» è in attesa di attivazione dopo la verifica del pagamento.`;
      case 'tr': return `"${x}" platformu ödeme doğrulamasının ardından aktivasyon bekliyor.`;
      case 'pt': return `A plataforma «${x}» aguarda ativação após verificação do pagamento.`;
      case 'zh': return `平台“${x}”付款核验后正在等待激活，完成后将解锁管理后台。`;
      case 'ja': return `プラットフォーム「${x}」は支払い確認後の有効化待ちです。確認完了後に管理画面が開放されます。`;
      default: return `Platform "${x}" is pending activation. Dashboard access will unlock upon verification.`;
    }
  }

  // Pattern 9: "منصة «X» معطلة مؤقتاً..."
  m = trimmed.match(/^منصة «(.+?)» معطلة/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `La plateforme « ${x} » est temporairement suspendue.`;
      case 'es': return `La plataforma «${x}» está temporalmente suspendida.`;
      case 'de': return `Die Plattform „${x}“ ist vorübergehend gesperrt.`;
      case 'it': return `La piattaforma «${x}» è temporaneamente sospesa.`;
      case 'tr': return `"${x}" platformu geçici olarak askıya alınmıştır.`;
      case 'pt': return `A plataforma «${x}» está temporariamente suspensa.`;
      case 'zh': return `平台“${x}”已暂时停用。`;
      case 'ja': return `プラットフォーム「${x}」は一時停止されています。`;
      default: return `Platform "${x}" is temporarily suspended.`;
    }
  }

  // Pattern 10: "تتصفح الآن منصة: X"
  m = trimmed.match(/^تتصفح الآن منصة:\s*(.+)$/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `Vous consultez : ${x}`;
      case 'es': return `Viendo actualmente: ${x}`;
      case 'de': return `Aktuelle Ansicht: ${x}`;
      case 'it': return `Stai visualizzando: ${x}`;
      case 'tr': return `Şu an görüntülenen: ${x}`;
      case 'pt': return `A visualizar: ${x}`;
      case 'zh': return `正在浏览：${x}`;
      case 'ja': return `閲覧中：${x}`;
      default: return `Currently viewing: ${x}`;
    }
  }

  // Pattern 11: "الحساب البنكي لـ X"
  m = trimmed.match(/^الحساب البنكي لـ\s*(.+)$/);
  if (m) {
    const x = m[1];
    switch (lang) {
      case 'fr': return `Compte bancaire de ${x}`;
      case 'es': return `Cuenta Bancaria de ${x}`;
      case 'de': return `Bankkonto von ${x}`;
      case 'it': return `Conto Bancario di ${x}`;
      case 'tr': return `${x} Banka Hesabı`;
      case 'pt': return `Conta Bancária de ${x}`;
      case 'zh': return `${x} 银行账户`;
      case 'ja': return `${x} の銀行口座`;
      default: return `Bank Account of ${x}`;
    }
  }

  // Pattern 12: "X يوم متبقي"
  m = trimmed.match(/^(\d+)\s*يوم متبقي$/);
  if (m) {
    const n = m[1];
    switch (lang) {
      case 'fr': return `${n} j restants`;
      case 'es': return `${n} días restantes`;
      case 'de': return `${n} Tage übrig`;
      case 'it': return `${n} giorni rimasti`;
      case 'tr': return `${n} gün kaldı`;
      case 'pt': return `${n} dias restantes`;
      case 'zh': return `剩余 ${n} 天`;
      case 'ja': return `残り ${n} 日`;
      default: return `${n} days left`;
    }
  }

  // Pattern 13: "التبرعات المحصلة (N حملات)"
  m = trimmed.match(/^التبرعات المحصلة \((\d+) حملات\)$/);
  if (m) {
    const n = m[1];
    switch (lang) {
      case 'fr': return `Dons collectés (${n} campagnes)`;
      case 'es': return `Donaciones Recaudadas (${n} campañas)`;
      case 'de': return `Gesammelte Spenden (${n} Kampagnen)`;
      case 'it': return `Donazioni Raccolte (${n} campagne)`;
      case 'tr': return `Toplanan Bağışlar (${n} kampanya)`;
      case 'pt': return `Donativos Angariados (${n} campanhas)`;
      case 'zh': return `已筹捐款（${n} 项活动）`;
      case 'ja': return `集まった寄付（${n} 件のキャンペーン）`;
      default: return `Collected Donations (${n} campaigns)`;
    }
  }

  return text;
}
