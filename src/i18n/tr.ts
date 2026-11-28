import { Language } from '../types';
import { PHRASES_PORTAL, PhraseEntry } from './phrasesPortal';
import { PHRASES_ADMIN } from './phrasesAdmin';
import { PHRASES_MASTER } from './phrasesMaster';

const MERGED_PHRASES: Record<string, PhraseEntry> = {
  ...PHRASES_PORTAL,
  ...PHRASES_ADMIN,
  ...PHRASES_MASTER,
};

/**
 * Registers additional translation entries at runtime or from modular dictionaries without overwriting existing curated keys.
 */
export function registerPhrases(entries: Record<string, PhraseEntry>) {
  for (const [ar, val] of Object.entries(entries)) {
    if (!MERGED_PHRASES[ar]) {
      MERGED_PHRASES[ar] = val;
    }
  }
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`
  );
}

/**
 * Primary phrase translator:
 * - When `lang === 'ar'`, returns the Arabic phrase (interpolated with `vars` if provided).
 * - Otherwise looks up exact match -> normalized whitespace match -> falls back `fr -> en -> ar`.
 */
export function tr(
  arText: string,
  lang: Language = 'ar',
  vars?: Record<string, string | number>
): string {
  if (!arText) return '';
  if (lang === 'ar') {
    return interpolate(arText, vars);
  }

  const entry =
    MERGED_PHRASES[arText] ||
    MERGED_PHRASES[arText.trim()] ||
    MERGED_PHRASES[arText.replace(/\s+/g, ' ').trim()];

  if (entry) {
    const picked = lang === 'fr' ? (entry.fr || entry.en) : (entry.en || entry.fr);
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
 * Translates common dynamic / parameterized Arabic notifications, toasts, and server status messages.
 */
export function translateDynamicPattern(text: string, lang: Language = 'ar'): string {
  if (!text || lang === 'ar') return text;

  const trimmed = text.trim();
  const direct = MERGED_PHRASES[trimmed];
  if (direct) {
    return lang === 'fr' ? (direct.fr || direct.en) : (direct.en || direct.fr);
  }

  // Pattern 1: "تم إنشاء منصة «X» بحالة «في انتظار الدفع»..."
  let m = trimmed.match(/^تم إنشاء منصة «(.+?)» بحالة «في انتظار الدفع»/);
  if (m) {
    return lang === 'fr'
      ? `La plateforme « ${m[1]} » a été créée avec le statut « En attente de paiement ». Veuillez régler les frais d’abonnement pour l’activer.`
      : `Platform "${m[1]}" has been created with "Pending Payment" status. Please complete the subscription payment to activate it.`;
  }

  // Pattern 2: "تم إنشاء وتفعيل منصة «X» وحفظها بنجاح!"
  m = trimmed.match(/^تم إنشاء وتفعيل منصة «(.+?)»/);
  if (m) {
    return lang === 'fr'
      ? `La plateforme « ${m[1]} » a été créée et activée avec succès !`
      : `Platform "${m[1]}" was created and activated successfully!`;
  }

  // Pattern 3: "تم تسجيل الدخول بنجاح! جاري تحويلك لمنصة «X»"
  m = trimmed.match(/^تم تسجيل الدخول بنجاح! جاري تحويلك لمنصة «(.+?)»/);
  if (m) {
    return lang === 'fr'
      ? `Connexion réussie ! Redirection vers « ${m[1]} »...`
      : `Signed in successfully! Redirecting to "${m[1]}"...`;
  }

  // Pattern 4: "مرحباً بك يا X! تم توجيهك إلى لوحة إدارة منصة «Y» بنجاح."
  m = trimmed.match(/^مرحب[ااً] بك يا (.+?)! تم توجيهك إلى لوحة إدارة منصة «(.+?)»/);
  if (m) {
    return lang === 'fr'
      ? `Bienvenue ${m[1]} ! Accès au panneau d’administration de « ${m[2]} » réussi.`
      : `Welcome ${m[1]}! Redirected to the admin dashboard of "${m[2]}".`;
  }

  // Pattern 5: "مرحبًا بك يا X! تم توجيهك إلى الواجهة العامة لـ «Y»."
  m = trimmed.match(/^مرحب[ااً] بك يا (.+?)! تم توجيهك إلى الواجهة العامة لـ «(.+?)»/);
  if (m) {
    return lang === 'fr'
      ? `Bienvenue ${m[1]} ! Redirection vers l’espace public de « ${m[2]} ».`
      : `Welcome ${m[1]}! Redirected to the public portal of "${m[2]}".`;
  }

  // Pattern 6: "تم الدخول إلى لوحة تحكم «X» بصلاحيات الأدمن الرئيسي بنجاح."
  m = trimmed.match(/^تم الدخول إلى لوحة تحكم «(.+?)»/);
  if (m) {
    return lang === 'fr'
      ? `Accès au tableau de bord de « ${m[1]} » avec privilèges Super Admin.`
      : `Entered "${m[1]}" admin dashboard with Master Admin privileges.`;
  }

  // Pattern 7: "منصة «X» في حالة «في انتظار الدفع»..."
  m = trimmed.match(/^منصة «(.+?)» في حالة «في انتظار الدفع»/);
  if (m) {
    return lang === 'fr'
      ? `La plateforme « ${m[1]} » est en attente de paiement. Veuillez régler l’abonnement requis.`
      : `Platform "${m[1]}" is pending payment. Please complete the required subscription fee.`;
  }

  // Pattern 8: "منصة «X» في حالة «في انتظار التفعيل»..."
  m = trimmed.match(/^منصة «(.+?)» في حالة «في انتظار التفعيل»/);
  if (m) {
    return lang === 'fr'
      ? `La plateforme « ${m[1]} » est en attente d’activation après vérification du paiement.`
      : `Platform "${m[1]}" is pending activation. Dashboard access will unlock upon verification.`;
  }

  // Pattern 9: "منصة «X» معطلة مؤقتاً..."
  m = trimmed.match(/^منصة «(.+?)» معطلة/);
  if (m) {
    return lang === 'fr'
      ? `La plateforme « ${m[1]} » est temporairement suspendue.`
      : `Platform "${m[1]}" is temporarily suspended.`;
  }

  // Pattern 10: "تتصفح الآن منصة: X"
  m = trimmed.match(/^تتصفح الآن منصة:\s*(.+)$/);
  if (m) {
    return lang === 'fr'
      ? `Vous consultez : ${m[1]}`
      : `Currently viewing: ${m[1]}`;
  }

  // Pattern 11: "الحساب البنكي لـ X"
  m = trimmed.match(/^الحساب البنكي لـ\s*(.+)$/);
  if (m) {
    return lang === 'fr'
      ? `Compte bancaire de ${m[1]}`
      : `Bank Account of ${m[1]}`;
  }

  // Pattern 12: "X يوم متبقي"
  m = trimmed.match(/^(\d+)\s*يوم متبقي$/);
  if (m) {
    return lang === 'fr'
      ? `${m[1]} j restants`
      : `${m[1]} days left`;
  }

  // Pattern 13: "التبرعات المحصلة (N حملات)"
  m = trimmed.match(/^التبرعات المحصلة \((\d+) حملات\)$/);
  if (m) {
    return lang === 'fr'
      ? `Dons collectés (${m[1]} campagnes)`
      : `Collected Donations (${m[1]} campaigns)`;
  }

  return text;
}
