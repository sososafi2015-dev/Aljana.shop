import type { FullPhraseEntry } from '../tr';

/**
 * Supplemental Association Dashboard phrases (AdminPanel, AddOperationModal,
 * ManageDonationsBenefit, CampaignsAdminManager) ensuring complete Spanish,
 * French, and English coverage with zero Arabic leakage.
 */
export const PHRASES_DASHBOARD_EXTRA: Record<string, FullPhraseEntry> = {
  // AdminPanel password & settings
  'يرجى إدخال كلمة المرور الجديدة أولاً.': {
    fr: 'Veuillez d’abord saisir le nouveau mot de passe.',
    en: 'Please enter the new password first.',
    es: 'Por favor, introduzca primero la nueva contraseña.',
  },
  'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل.': {
    fr: 'Le nouveau mot de passe doit contenir au moins 6 caractères ou chiffres.',
    en: 'The new password must be at least 6 characters or digits.',
    es: 'La nueva contraseña debe tener al menos 6 caracteres o dígitos.',
  },
  'كلمة المرور طويلة جداً (الحد الأقصى 128 حرفاً).': {
    fr: 'Le mot de passe est trop long (maximum 128 caractères).',
    en: 'Password is too long (maximum 128 characters).',
    es: 'La contraseña es demasiado larga (máximo 128 caracteres).',
  },
  'تعذر تحديث كلمة المرور. يرجى المحاولة مرة أخرى.': {
    fr: 'Impossible de mettre à jour le mot de passe. Veuillez réessayer.',
    en: 'Unable to update password. Please try again.',
    es: 'No se pudo actualizar la contraseña. Inténtelo de nuevo.',
  },
  'تم تحديث كلمة المرور وتفعيلها بنجاح في نظام المصادقة (Firebase Authentication).': {
    fr: 'Mot de passe mis à jour et activé avec succès dans Firebase Authentication.',
    en: 'Password updated and activated successfully in Firebase Authentication.',
    es: 'Contraseña actualizada y activada correctamente en Firebase Authentication.',
  },
  'أدخل كلمة مرور جديدة (6 أحرف على الأقل)': {
    fr: 'Saisissez un nouveau mot de passe (6 caractères min.)',
    en: 'Enter a new password (at least 6 characters)',
    es: 'Introduzca una nueva contraseña (mínimo 6 caracteres)',
  },
  'مقتصر على المدير الرئيسي للجمعية': {
    fr: 'Réservé à l’administrateur principal de l’association',
    en: 'Restricted to the primary association administrator',
    es: 'Restringido al administrador principal de la asociación',
  },
  'جاري حفظ وتفعيل كلمة المرور...': {
    fr: 'Enregistrement et activation du mot de passe...',
    en: 'Saving and activating password...',
    es: 'Guardando y activando la contraseña...',
  },
  'تحديث وتفعيل كلمة المرور': {
    fr: 'Mettre à jour et activer le mot de passe',
    en: 'Update & Activate Password',
    es: 'Actualizar y activar contraseña',
  },
  '6 أحرف أو أرقام على الأقل — اتركه فارغاً للإبقاء على كلمة المرور الحالية': {
    fr: 'Au moins 6 caractères — laissez vide pour conserver le mot de passe actuel',
    en: 'At least 6 characters — leave blank to keep current password',
    es: 'Al menos 6 caracteres — déjelo vacío para conservar la contraseña actual',
  },

  // CampaignsAdminManager & ManageContributions deletion lock
  'تم منع حذف المساهمات والانخراطات نهائياً لأدمن الجمعية حفاظاً على سلامة السجل المالي.': {
    fr: 'La suppression des contributions et adhésions est définitivement désactivée pour les administrateurs afin de préserver l’intégrité financière.',
    en: 'Deleting contributions and memberships is permanently disabled for association admins to protect financial integrity.',
    es: 'La eliminación de contribuciones y membresías está deshabilitada permanentemente para los administradores para proteger la integridad financiera.',
  },
  'تم منع حذف المساهمات والانخراطات نهائياً لأدمن الجمعية.': {
    fr: 'La suppression des contributions et adhésions est définitivement bloquée pour l’administrateur.',
    en: 'Deleting contributions and memberships is permanently disabled for association admins.',
    es: 'La eliminación de contribuciones y membresías está bloqueada permanentemente para el administrador.',
  },

  // AddOperationModal
  'تعذر معالجة الملف المرفوع. يرجى تجربة ملف آخر.': {
    fr: 'Impossible de traiter le fichier importé. Veuillez essayer un autre fichier.',
    en: 'Unable to process the uploaded file. Please try another file.',
    es: 'No se pudo procesar el archivo subido. Pruebe con otro archivo.',
  },
  'مثال: عملية تشجير وغرس 150 شجرة زيتون': {
    fr: 'Ex. : Campagne de reboisement et plantation de 150 arbres',
    en: 'e.g. Tree-planting campaign of 150 olive trees',
    es: 'Ej.: Campaña de reforestación y plantación de 150 árboles',
  },
  'مثال: استخلاص واجب انخراط سنوي': {
    fr: 'Ex. : Encaissement de la cotisation annuelle',
    en: 'e.g. Annual membership fee collection',
    es: 'Ej.: Cobro de cuota anual de membresía',
  },
  'طريقة الدفع / الاستخلاص *': {
    fr: 'Mode de paiement / encaissement *',
    en: 'Payment / Collection Method *',
    es: 'Método de pago / cobro *',
  },
  'تحويل بنكي (Virement)': {
    fr: 'Virement bancaire',
    en: 'Bank Transfer',
    es: 'Transferencia bancaria',
  },
  'نقداً (Espèces)': {
    fr: 'Espèces',
    en: 'Cash',
    es: 'Efectivo',
  },
  'شيك بنكي (Chèque)': {
    fr: 'Chèque bancaire',
    en: 'Bank Check',
    es: 'Cheque bancario',
  },
  'دفع إلكتروني (En ligne)': {
    fr: 'Paiement en ligne',
    en: 'Online Payment',
    es: 'Pago en línea',
  },
  'حالة الدفع الفعلية للمساهمة / المدخول *': {
    fr: 'Statut réel du paiement de la contribution / recette *',
    en: 'Actual Payment Status of Contribution / Income *',
    es: 'Estado real de pago de la contribución / ingreso *',
  },
  'مدفوعة فعلياً ومعتمدة ومكتملة (تُحتسب في الرصيد)': {
    fr: 'Effectivement payée et validée (incluse dans le solde)',
    en: 'Paid, verified & completed (counted in balance)',
    es: 'Pagada, verificada y completada (incluida en el saldo)',
  },
  'في انتظار الدفع / قيد التحقق (مستبعدة من الرصيد المحصل)': {
    fr: 'En attente de paiement / vérification (exclue du solde)',
    en: 'Pending payment / verification (excluded from balance)',
    es: 'Pendiente de pago / verificación (excluida del saldo)',
  },
  'لم يتم الدفع (مستبعدة من الرصيد المحصل)': {
    fr: 'Non payée (exclue du solde)',
    en: 'Unpaid (excluded from balance)',
    es: 'No pagada (excluida del saldo)',
  },
  'ربط بالمنخرط (اختياري)': {
    fr: 'Associer à un adhérent (optionnel)',
    en: 'Link to Member (optional)',
    es: 'Vincular a un miembro (opcional)',
  },
  '-- بدون تحديد منخرط --': {
    fr: '-- Aucun adhérent sélectionné --',
    en: '-- No member selected --',
    es: '-- Sin miembro seleccionado --',
  },
  'وصف العملية والتفاصيل': {
    fr: 'Description et détails de l’opération',
    en: 'Operation Description & Details',
    es: 'Descripción y detalles de la operación',
  },
  'اكتب تفاصيل التكلفة ومبرر الصرف أو مصدر المساهمة...': {
    fr: 'Saisissez les détails du coût, la justification ou la source de la contribution...',
    en: 'Enter cost details, expense justification, or contribution source...',
    es: 'Escriba los detalles del gasto, justificación o fuente de la contribución...',
  },
  'وثائق وفواتير الإثبات (رفع من الهاتف أو الحاسوب)': {
    fr: 'Justificatifs et factures (téléverser depuis mobile ou ordinateur)',
    en: 'Proof Documents & Invoices (upload from phone or computer)',
    es: 'Documentos justificativos y facturas (subir desde móvil u ordenador)',
  },
  'جاري معالجة وتحسين جودة الوثيقة...': {
    fr: 'Traitement et optimisation du document...',
    en: 'Processing and optimizing document quality...',
    es: 'Procesando y optimizando la calidad del documento...',
  },
  'الحفاظ على وضوح أرقام وتفاصيل الفاتورة': {
    fr: 'Préservation de la lisibilité des montants et détails de la facture',
    en: 'Preserving clarity of invoice numbers and details',
    es: 'Conservando la nitidez de los importes y detalles de la factura',
  },
  'اضغط لاختيار صورة الفاتورة أو الوصل من جهازك': {
    fr: 'Cliquez pour sélectionner la facture ou le reçu depuis votre appareil',
    en: 'Click to select an invoice or receipt image from your device',
    es: 'Haga clic para seleccionar la imagen de la factura o recibo desde su dispositivo',
  },
  'يدعم صور الوصولات والفواتير (JPG, PNG, WebP) ومستندات PDF الرسمية': {
    fr: 'Prend en charge les images (JPG, PNG, WebP) et les documents PDF officiels',
    en: 'Supports receipt/invoice images (JPG, PNG, WebP) and official PDF documents',
    es: 'Admite imágenes de recibos y facturas (JPG, PNG, WebP) y documentos PDF oficiales',
  },
  'اختيار ملف من الهاتف أو الحاسوب': {
    fr: 'Choisir un fichier depuis le mobile ou l’ordinateur',
    en: 'Choose file from phone or computer',
    es: 'Elegir archivo desde móvil u ordenador',
  },
  'انقر للمعاينة الكاملة': {
    fr: 'Cliquez pour un aperçu complet',
    en: 'Click for full preview',
    es: 'Haga clic para vista previa completa',
  },
  'جاهز': {
    fr: 'Prêt',
    en: 'Ready',
    es: 'Listo',
  },
  'تم تحسين الحجم مع الحفاظ على الوضوح': {
    fr: 'Taille optimisée tout en préservant la netteté',
    en: 'Size optimized while preserving clarity',
    es: 'Tamaño optimizado manteniendo la nitidez',
  },
  'معاينة الوثيقة': {
    fr: 'Aperçu du document',
    en: 'Preview Document',
    es: 'Vista previa del documento',
  },
  'استبدال بملف آخر': {
    fr: 'Remplacer par un autre fichier',
    en: 'Replace with another file',
    es: 'Reemplazar por otro archivo',
  },
  'استبدال': {
    fr: 'Remplacer',
    en: 'Replace',
    es: 'Reemplazar',
  },
  'جاري الحفظ...': {
    fr: 'Enregistrement...',
    en: 'Saving...',
    es: 'Guardando...',
  },
  'معاينة الوثيقة المرفقة:': {
    fr: 'Aperçu du document joint :',
    en: 'Attached document preview:',
    es: 'Vista previa del documento adjunto:',
  },
  'الحجم:': {
    fr: 'Taille :',
    en: 'Size:',
    es: 'Tamaño:',
  },
  'النوع:': {
    fr: 'Type :',
    en: 'Type:',
    es: 'Tipo:',
  },
  'مستند PDF': {
    fr: 'Document PDF',
    en: 'PDF Document',
    es: 'Documento PDF',
  },
  'سيتم حفظ هذه الوثيقة وإرفاقها تلقائيًا بالعملية المالية.': {
    fr: 'Ce document sera enregistré et joint automatiquement à l’opération financière.',
    en: 'This document will be saved and automatically attached to the financial operation.',
    es: 'Este documento se guardará y adjuntará automáticamente a la operación financiera.',
  },

  // ManageDonationsBenefit
  'تم تفعيل الظهور في واجهة المنصة واستقبال التبرعات وحفظ الإعدادات في قاعدة البيانات بنجاح!': {
    fr: 'Visibilité publique et réception des dons activées et enregistrées avec succès !',
    en: 'Public portal visibility and donation reception enabled and saved successfully!',
    es: '¡Visibilidad pública y recepción de donaciones activadas y guardadas con éxito!',
  },
  'تم تعطيل الظهور وإخفاء الجمعية من قسم التبرعات بالواجهة العامة وحفظ التغييرات بنجاح!': {
    fr: 'Visibilité désactivée et association masquée de la section dons avec succès !',
    en: 'Visibility disabled and association hidden from public donations section successfully!',
    es: '¡Visibilidad desactivada y asociación ocultada de la sección de donaciones con éxito!',
  },
  'حدث خطأ أثناء حفظ التغييرات في قاعدة البيانات. يرجى المحاولة مرة أخرى.': {
    fr: 'Une erreur s’est produite lors de l’enregistrement. Veuillez réessayer.',
    en: 'An error occurred while saving changes to the database. Please try again.',
    es: 'Se produjo un error al guardar los cambios en la base de datos. Inténtelo de nuevo.',
  },
  'بوابة جمع التبرعات والمشاريع التنموية': {
    fr: 'Portail de collecte de dons et projets de développement',
    en: 'Donations & Development Projects Portal',
    es: 'Portal de recaudación de donaciones y proyectos de desarrollo',
  },
  'تحكم في ظهور جمعيتكم بواجهة المنصة لاستقبال مساهمات وتبرعات المحسنين، الشركاء، والجالية بالخارج.': {
    fr: 'Contrôlez la visibilité de votre association sur le portail pour recevoir les dons des bienfaiteurs, partenaires et diaspora.',
    en: 'Control your association’s public visibility to receive contributions from donors, partners, and supporters abroad.',
    es: 'Controle la visibilidad de su asociación en el portal para recibir donaciones de benefactores, socios y colaboradores.',
  },
  'الجمعية المستهدفة': {
    fr: 'Association ciblée',
    en: 'Target Association',
    es: 'Asociación seleccionada',
  },
  'جمعية النور للتنمية والتضامن': {
    fr: 'Association Al-Nour pour le Développement et la Solidarité',
    en: 'Al-Nour Association for Development & Solidarity',
    es: 'Asociación Al-Nour para el Desarrollo y la Solidaridad',
  },
  'المغرب': {
    fr: 'Maroc',
    en: 'Morocco',
    es: 'Marruecos',
  },
  'ظهور بواجهة المنصة من أجل تلقي التبرعات': {
    fr: 'Visibilité sur le portail pour recevoir des dons',
    en: 'Appear on platform portal to receive donations',
    es: 'Visibilidad en el portal para recibir donaciones',
  },
  'مفعل ويظهر للعموم': {
    fr: 'Activé et visible au public',
    en: 'Enabled & Publicly Visible',
    es: 'Activado y visible al público',
  },
  'معطل ومخفي حالياً': {
    fr: 'Désactivé et masqué actuellement',
    en: 'Disabled & Currently Hidden',
    es: 'Desactivado y oculto actualmente',
  },
  'سوف تتمكن من تلقي التبرعات من طرف المحسنين والقطاع الخاص والجالية المقيمة بالخارج والحصول على منخرطين جدد.': {
    fr: 'Vous pourrez recevoir des dons de bienfaiteurs, du secteur privé et de la diaspora, et accueillir de nouveaux adhérents.',
    en: 'You will be able to receive donations from supporters, private sponsors, and abroad, and attract new members.',
    es: 'Podrá recibir donaciones de benefactores, el sector privado y colaboradores externos, además de atraer nuevos miembros.',
  },
  'عند التفعيل': {
    fr: 'Lorsque activé',
    en: 'When Enabled',
    es: 'Al activar',
  },
  'غير نشطة': {
    fr: 'Inactive',
    en: 'Inactive',
    es: 'Inactiva',
  },
  'تظهر الجمعية تلقائياً في واجهة المنصة': {
    fr: 'L’association apparaît automatiquement sur le portail',
    en: 'The association automatically appears on the platform portal',
    es: 'La asociación aparece automáticamente en el portal de la plataforma',
  },
  'داخل قسم:': {
    fr: 'Dans la section :',
    en: 'Inside section:',
    es: 'Dentro de la sección:',
  },
  '«تبرع وشارك في مشاريع التنمية»': {
    fr: '« Faire un don et participer aux projets de développement »',
    en: '“Donate & Participate in Development Projects”',
    es: '«Dona y participa en proyectos de desarrollo»',
  },
  'تُعرض بطاقة الجمعية، مشاريعها التنموية، وحملات التبرع للزوار والمتبرعين.': {
    fr: 'La fiche de l’association, ses projets et campagnes de dons sont affichés aux visiteurs et donateurs.',
    en: 'Your association card, development projects, and donation campaigns are displayed to visitors and donors.',
    es: 'Se muestran la ficha de la asociación, sus proyectos de desarrollo y campañas de donación a visitantes y donantes.',
  },
  'عند التعطيل': {
    fr: 'Lorsque désactivé',
    en: 'When Disabled',
    es: 'Al desactivar',
  },
  'تختفي الجمعية مباشرة من قسم': {
    fr: 'L’association disparaît immédiatement de la section',
    en: 'The association is immediately hidden from section',
    es: 'La asociación se oculta inmediatamente de la sección',
  },
  'في الواجهة العامة للمنصة.': {
    fr: 'sur le portail public de la plateforme.',
    en: 'on the public platform portal.',
    es: 'en el portal público de la plataforma.',
  },
  'تبقى جميع بياناتكم، حملاتكم، وأنشطتكم محفوظة بالكامل دون أي حذف.': {
    fr: 'Toutes vos données, campagnes et activités restent entièrement préservées sans aucune suppression.',
    en: 'All your data, campaigns, and activities remain completely preserved without any deletion.',
    es: 'Todos sus datos, campañas y actividades se conservan íntegramente sin ninguna eliminación.',
  },
  'المزايا المكتسبة عند تفعيل الظهور للعموم:': {
    fr: 'Avantages de l’activation de la visibilité publique :',
    en: 'Benefits of enabling public visibility:',
    es: 'Ventajas al activar la visibilidad pública:',
  },
  'تلقي التبرعات المباشرة': {
    fr: 'Recevoir des dons directs',
    en: 'Receive Direct Donations',
    es: 'Recibir donaciones directas',
  },
  'استقبال دعم مالي موجه لمشاريع الجمعية وحملاتها الخيرية.': {
    fr: 'Recevez un soutien financier dédié aux projets et campagnes caritatives de l’association.',
    en: 'Receive targeted financial support for your association’s projects and charity campaigns.',
    es: 'Reciba apoyo financiero dirigido a los proyectos y campañas benéficas de la asociación.',
  },
  'استقطاب منخرطين جدد': {
    fr: 'Attirer de nouveaux adhérents',
    en: 'Attract New Members',
    es: 'Atraer nuevos miembros',
  },
  'إتاحة الانخراط للجمهور والجالية بالخارج بسهولة.': {
    fr: 'Facilitez l’adhésion du public et de la diaspora en toute simplicité.',
    en: 'Make membership registration easy for the public and supporters abroad.',
    es: 'Facilite la inscripción de nuevos miembros del público y colaboradores externos.',
  },
  'إدارة مستقلة ومحمية': {
    fr: 'Gestion indépendante et sécurisée',
    en: 'Independent & Protected Management',
    es: 'Gestión independiente y protegida',
  },
  'إعداد مستقل لكل جمعية ومحفوظ بشكل دائم بقاعدة البيانات.': {
    fr: 'Paramètre indépendant par association enregistré de façon permanente en base de données.',
    en: 'Independent setting per association permanently saved in the database.',
    es: 'Configuración independiente para cada asociación guardada permanentemente en la base de datos.',
  },
  'توجد تغييرات غير محفوظة! اضغط على زر حفظ التغييرات لاعتمادها.': {
    fr: 'Modifications non enregistrées ! Cliquez sur Enregistrer pour les appliquer.',
    en: 'Unsaved changes! Click Save Changes to apply them.',
    es: '¡Hay cambios sin guardar! Haga clic en Guardar cambios para aplicarlos.',
  },
  'الحالة الحالية محفوظة ومتزامنة بقاعدة البيانات': {
    fr: 'L’état actuel est enregistré et synchronisé avec la base de données',
    en: 'Current status is saved and synchronized with the database',
    es: 'El estado actual está guardado y sincronizado con la base de datos',
  },
  'جاري الحفظ في قاعدة البيانات...': {
    fr: 'Enregistrement dans la base de données...',
    en: 'Saving to database...',
    es: 'Guardando en la base de datos...',
  },
};
