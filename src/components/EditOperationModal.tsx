import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { FinancialOperation, Member, OperationType, ExpenseCategory, PaymentMethodType, AssociationSettings } from '../types';
import {
  X,
  Save,
  TrendingUp,
  TrendingDown,
  CreditCard,
  Banknote,
  FileText,
  Calendar,
  AlertCircle,
  Loader2,
  Lock,
  ShieldCheck,
  CheckCircle2,
  Paperclip,
  User,
  Upload,
  Image as ImageIcon,
  Trash2,
  RefreshCw,
  Eye,
  FileCheck,
  ExternalLink,
} from 'lucide-react';
import { processInvoiceDocument, formatFileSize, OptimizedProofFile } from '../utils/documentOptimizer';
import { SmartAmount } from './SmartAmount';
import { resolveAssociationCurrency, getCurrencyLabel } from '../utils/currencyEngine';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';

interface EditOperationModalProps {
  operation: FinancialOperation | null;
  members?: Member[];
  settings?: AssociationSettings;
  isOpen: boolean;
  onClose: () => void;
  onSave: (updatedFields: Partial<FinancialOperation>) => Promise<any>;
  canEdit: boolean;
  lang?: 'ar' | 'fr' | 'en';
}

const expenseCategories: { key: ExpenseCategory; label: string }[] = [
  { key: 'tree_planting', label: 'حملات التشجير والمساحات الخضراء' },
  { key: 'social_aid', label: 'المساعدات الاجتماعية والقفف' },
  { key: 'equipment', label: 'شراء وتجهيز المعدات والأدوات' },
  { key: 'education', label: 'دعم التعليم والأنشطة المدرسية' },
  { key: 'health_caravan', label: 'القوافل الصحية والطبية' },
  { key: 'maintenance', label: 'الصيانة والبنية التحتية' },
  { key: 'ramadan_aid', label: 'مبادرات قفة رمضان' },
  { key: 'other', label: 'مصاريف أخرى متنوعة' },
];

const incomeCategories = [
  { key: 'membership_fee', label: 'واجبات انخراط واشتراكات الأعضاء' },
  { key: 'donation', label: 'تبرعات مالية عامة ومحسنين' },
  { key: 'sponsor', label: 'رعاية ودعم مشاريع الجمعية' },
  { key: 'other', label: 'مداخيل ومساهمات أخرى' },
];

const paymentMethods: { key: PaymentMethodType; label: string }[] = [
  { key: 'cash', label: 'نقداً (وفق وصل معتمد)' },
  { key: 'bank_transfer', label: 'تحويل بنكي / إيداع بحساب الجمعية' },
  { key: 'check', label: 'شيك بنكي' },
  { key: 'online', label: 'دفع إلكتروني / بطاقة بنكية' },
  { key: 'other', label: 'طريقة دفع أخرى' },
];

export const EditOperationModal: React.FC<EditOperationModalProps> = ({
  operation,
  members = [],
  settings,
  isOpen,
  onClose,
  onSave,
  canEdit,
  lang: propLang,
}) => {
  const { language: ctxLang } = useLanguage();
  const lang = propLang || ctxLang;
  const isRtl = lang === 'ar';

  if (!isOpen || !operation) return null;
  const assocCurrency = resolveAssociationCurrency(settings);
  const currLabel = getCurrencyLabel(assocCurrency, lang);
  const currName = lang === 'fr' ? assocCurrency.nameFr : lang === 'en' ? assocCurrency.nameEn : assocCurrency.nameAr;

  const [type, setType] = useState<OperationType>(operation.type);
  const [title, setTitle] = useState<string>(operation.title);
  const [amount, setAmount] = useState<number | string>(operation.amount);
  const [date, setDate] = useState<string>(operation.date);
  const [category, setCategory] = useState<string>(operation.category);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodType>(operation.paymentMethod || 'bank_transfer');
  const [description, setDescription] = useState<string>(operation.description || '');
  const [memberId, setMemberId] = useState<string>(operation.memberId || '');
  
  // Proof document upload state
  const [proofUrl, setProofUrl] = useState<string>(operation.proofUrls?.[0] || '');
  const [proofFile, setProofFile] = useState<OptimizedProofFile | null>(null);
  const [isProcessingFile, setIsProcessingFile] = useState<boolean>(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Sync state when operation changes
  useEffect(() => {
    if (operation) {
      setType(operation.type);
      setTitle(operation.title);
      setAmount(operation.amount);
      setDate(operation.date);
      setCategory(operation.category);
      setPaymentMethod(operation.paymentMethod || 'bank_transfer');
      setDescription(operation.description || '');
      setMemberId(operation.memberId || '');
      setProofUrl(operation.proofUrls?.[0] || '');
      setProofFile(null);
      setFileError(null);
      setErrorMessage(null);
    }
  }, [operation]);

  const handleFileSelect = async (file: File) => {
    setFileError(null);
    setIsProcessingFile(true);

    try {
      const optimized = await processInvoiceDocument(file);
      setProofFile(optimized);
      setProofUrl(optimized.dataUrl);
    } catch (err: any) {
      setFileError(err?.message || tr('تعذر معالجة الملف المرفوع. يرجى تجربة ملف آخر.', lang));
    } finally {
      setIsProcessingFile(false);
    }
  };

  const onFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileSelect(file);
    }
    if (e.target) {
      e.target.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileSelect(file);
    }
  };

  const handleRemoveProof = () => {
    setProofFile(null);
    setProofUrl('');
    setFileError(null);
  };

  const handleTriggerFileInput = () => {
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) {
      setErrorMessage(tr('لا تملك صلاحية تعديل العمليات المالية.', lang));
      return;
    }

    if (isSubmitting) return; // Prevent rapid multiple clicks

    const numAmount = Number(amount);
    if (!numAmount || numAmount <= 0) {
      setErrorMessage(tr('يرجى إدخال مبلغ صحيح أكبر من الصفر.', lang));
      return;
    }

    if (!title.trim()) {
      setErrorMessage(tr('يرجى إدخال بيان وعنوان العملية.', lang));
      return;
    }

    if (!date) {
      setErrorMessage(tr('يرجى تحديد تاريخ العملية.', lang));
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    const selectedMember = members.find((m) => m.id === memberId);

    const updatedFields: Partial<FinancialOperation> = {
      type,
      title: title.trim(),
      amount: numAmount,
      date,
      category: category as any,
      paymentMethod,
      description: description.trim(),
      memberId: memberId || undefined,
      memberName: selectedMember ? selectedMember.fullName : operation.memberName,
      proofUrls: proofUrl.trim() ? [proofUrl.trim()] : [],
    };

    try {
      const res = await onSave(updatedFields);
      if (res && res.success === false) {
        setErrorMessage(res.error || tr('حدث خطأ أثناء حفظ التعديل.', lang));
        setIsSubmitting(false);
        return;
      }
      onClose();
    } catch (err: any) {
      setErrorMessage(err?.message || tr('تعذر حفظ التعديل.', lang));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      id="edit-operation-modal-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto"
      onClick={onClose}
    >
      <div
        id="edit-operation-modal-card"
        className="relative w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
        dir={isRtl ? 'rtl' : 'ltr'}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-100 text-emerald-800">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  {tr('تعديل العملية المالية', lang)}
                </h3>
                <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded-md bg-slate-900 text-white shadow-xs">
                  {operation.code}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {tr('حفظ التعديلات في نفس السجل المالي الأصلي وإعادة احتساب الرصيد وتوثيق المراجعة', lang)}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
            title={tr('إلغاء', lang)}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Informative Notice & Integrity Assurance */}
        <div className="px-5 py-2.5 bg-emerald-50 border-b border-emerald-100 flex items-center gap-2 text-xs text-emerald-900">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>
            <strong>{tr('ضمان سلامة السجلات:', lang)}</strong> {tr('يتم تحديث هذا السجل في مكانه دون إنشاء سجل جديد، ويعاد ضبط رصيد الجمعية فورًا.', lang)}
          </span>
        </div>

        {/* Error Alert */}
        {errorMessage && (
          <div className="mx-5 mt-4 p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-800 font-medium">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
          {/* Operation Type Switcher */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              {tr('طبيعة المعاملة المالية:', lang)}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setType('income');
                  if (!incomeCategories.some((c) => c.key === category)) {
                    setCategory('membership_fee');
                  }
                }}
                className={`flex items-center justify-center gap-2 p-3 rounded-xl border text-xs sm:text-sm font-bold transition-all ${
                  type === 'income'
                    ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <TrendingUp className="w-4 h-4" />
                <span>{tr('مدخول / مساهمة (+)', lang)}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setType('expense');
                  if (!expenseCategories.some((c) => c.key === category)) {
                    setCategory('social_aid');
                  }
                }}
                className={`flex items-center justify-center gap-2 p-3 rounded-xl border text-xs sm:text-sm font-bold transition-all ${
                  type === 'expense'
                    ? 'bg-rose-600 text-white border-rose-700 shadow-xs'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <TrendingDown className="w-4 h-4" />
                <span>{tr('مصروف عمل خيري (-)', lang)}</span>
              </button>
            </div>
          </div>

          {/* Title & Amount Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('بيان وعنوان العملية', lang)} <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={tr('مثال: اقتناء أشجار زيتون لحملة التشجير', lang)}
                required
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('المبلغ', lang)} ({currName}) <span className="text-rose-600">*</span>
              </label>
              <div className="relative">
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                  className="w-full pe-14 ps-3 py-2 text-sm font-bold font-mono bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all"
                />
                <span className="absolute end-3 top-2.5 text-xs font-bold text-slate-500 font-mono">
                  {currLabel}
                </span>
              </div>
              {Number(amount) > 0 && (
                <div className="text-[11px] text-slate-500 mt-1">
                  <SmartAmount amount={Number(amount)} baseCurrencyCode={assocCurrency.code} lang={lang} layout="inline" />
                </div>
              )}
            </div>
          </div>

          {/* Date, Category & Payment Method */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('تاريخ العملية', lang)} <span className="text-rose-600">*</span>
              </label>
              <div className="relative">
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('التصنيف المعتمد:', lang)}
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all"
              >
                {type === 'income'
                  ? incomeCategories.map((c) => (
                      <option key={c.key} value={c.key}>
                        {tr(c.label, lang)}
                      </option>
                    ))
                  : expenseCategories.map((c) => (
                      <option key={c.key} value={c.key}>
                        {tr(c.label, lang)}
                      </option>
                    ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('طريقة الدفع أو التحصيل:', lang)}
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethodType)}
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all font-medium"
              >
                {paymentMethods.map((m) => (
                  <option key={m.key} value={m.key}>
                    {tr(m.label, lang)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Member Link (Optional, especially for membership fees or individual donations) */}
          {members.length > 0 && (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('ربط بالمنخرط أو العضو المساهم (اختياري):', lang)}
              </label>
              <select
                value={memberId}
                onChange={(e) => setMemberId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all"
              >
                <option value="">{tr('-- بدون ربط بعضو محدد (عملية عامة) --', lang)}</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.fullName} ({m.memberCode})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Description */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              {tr('وصف وتفاصيل العملية:', lang)}
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={tr('تفاصيل التكاليف، أرقام الفواتير، أسماء المستفيدين، أو بنود الصرف...', lang)}
              className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all"
            />
          </div>

          {/* Proof Document / Invoice Direct Upload (بدل رابط الصورة / الوصل) */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs sm:text-sm font-bold text-slate-800 flex items-center gap-1.5">
                <FileCheck className="w-4 h-4 text-emerald-600" />
                <span>{tr('وثائق وفواتير الإثبات (رفع من الهاتف أو الحاسوب)', lang)}</span>
              </label>
              <span className="text-[11px] text-slate-500 font-medium bg-slate-100 px-2 py-0.5 rounded-md">
                {tr('اختياري', lang)}
              </span>
            </div>

            {/* Hidden native file input */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              onChange={onFileInputChange}
              className="hidden"
              id="edit-operation-proof-file-input"
            />

            {/* File Error Notice */}
            {fileError && (
              <div className="mb-2 p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{fileError}</span>
              </div>
            )}

            {/* Upload Zone (When no file or URL attached) */}
            {!proofUrl && !proofFile ? (
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={handleTriggerFileInput}
                className={`border-2 border-dashed rounded-2xl p-5 text-center cursor-pointer transition-all ${
                  isDragging
                    ? 'border-emerald-500 bg-emerald-50/80 scale-[0.99]'
                    : 'border-slate-300 bg-slate-50/60 hover:bg-emerald-50/30 hover:border-emerald-400'
                }`}
              >
                {isProcessingFile ? (
                  <div className="py-3 flex flex-col items-center justify-center gap-2">
                    <Loader2 className="w-7 h-7 text-emerald-600 animate-spin" />
                    <p className="text-xs font-bold text-slate-700">{tr('جاري معالجة وتحسين جودة الوثيقة...', lang)}</p>
                    <span className="text-[11px] text-slate-500">{tr('الحفاظ على وضوح أرقام وتفاصيل الفاتورة', lang)}</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center gap-2">
                    <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shadow-xs">
                      <Upload className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-xs sm:text-sm font-bold text-slate-800">
                        {tr('اضغط لرفع صورة الفاتورة أو الوصل من جهازك', lang)}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {tr('يدعم صور الوصولات والفواتير ومستندات PDF الرسمية', lang)}
                      </p>
                    </div>
                    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white border border-slate-200 shadow-2xs text-xs font-bold text-emerald-800 mt-1">
                      <ImageIcon className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{tr('اختيار ملف جديد', lang)}</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* File Preview Card (When file is present) */
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3 sm:p-4 transition-all">
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  {/* Thumbnail / Document icon */}
                  <div className="flex items-center gap-3 w-full sm:w-auto">
                    {proofUrl.startsWith('data:application/pdf') || proofUrl.toLowerCase().includes('.pdf') ? (
                      <div
                        onClick={() => setIsPreviewModalOpen(true)}
                        className="w-16 h-16 rounded-xl bg-rose-100 text-rose-700 flex flex-col items-center justify-center shrink-0 border border-rose-200 shadow-2xs cursor-pointer hover:bg-rose-200 transition-colors"
                        title={tr('انقر للمعاينة الكاملة', lang)}
                      >
                        <FileText className="w-7 h-7" />
                        <span className="text-[10px] font-bold mt-0.5">PDF</span>
                      </div>
                    ) : (
                      <div
                        onClick={() => setIsPreviewModalOpen(true)}
                        className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200 bg-white shrink-0 shadow-2xs cursor-pointer group"
                        title={tr('انقر للمعاينة الكاملة', lang)}
                      >
                        <img
                          src={proofUrl}
                          alt={tr('وصل العملية', lang)}
                          className="w-full h-full object-cover transition-transform group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity text-white">
                          <Eye className="w-4 h-4" />
                        </div>
                      </div>
                    )}

                    {/* Metadata */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h5 className="text-xs sm:text-sm font-bold text-slate-900 truncate max-w-[200px] sm:max-w-[280px]">
                          {proofFile ? proofFile.name : tr('الوثيقة الحالية المرفقة بالعملية', lang)}
                        </h5>
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded-full shrink-0">
                          <CheckCircle2 className="w-3 h-3" />
                          {proofFile ? tr('ملف جديد', lang) : tr('محفوظ', lang)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 mt-1">
                        {proofFile ? (
                          <>
                            <span className="font-mono font-medium">
                              {formatFileSize(proofFile.size)}
                            </span>
                            {proofFile.originalSize > proofFile.size && (
                              <span className="text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded text-[10px] font-medium">
                                {tr('تم تحسين الحجم مع الحفاظ على الوضوح', lang)}
                              </span>
                            )}
                          </>
                        ) : (
                          <span>{tr('وصل أو فاتورة إثبات معتمدة', lang)}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Actions: Preview, Replace, Delete */}
                  <div className="flex items-center gap-1.5 w-full sm:w-auto justify-end pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-200">
                    <button
                      type="button"
                      onClick={() => setIsPreviewModalOpen(true)}
                      className="p-2 rounded-xl text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 text-xs font-bold transition-colors flex items-center gap-1"
                      title={tr('معاينة الوثيقة', lang)}
                    >
                      <Eye className="w-3.5 h-3.5 text-emerald-600" />
                      <span className="hidden sm:inline">{tr('معاينة', lang)}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleTriggerFileInput}
                      className="p-2 rounded-xl text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 text-xs font-bold transition-colors flex items-center gap-1"
                      title={tr('استبدال بملف آخر من الجهاز', lang)}
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-slate-600" />
                      <span>{tr('استبدال', lang)}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleRemoveProof}
                      className="p-2 rounded-xl text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-xs font-bold transition-colors flex items-center gap-1"
                      title={tr('حذف الوثيقة', lang)}
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                      <span>{tr('حذف', lang)}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors"
            >
              {tr('إلغاء التعديل', lang)}
            </button>

            <button
              type="submit"
              disabled={isSubmitting || !canEdit}
              id="save-operation-edit-btn"
              className={`flex items-center gap-2 px-6 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white shadow-xs transition-all ${
                !canEdit
                  ? 'bg-slate-400 cursor-not-allowed'
                  : isSubmitting
                  ? 'bg-emerald-400 cursor-wait'
                  : 'bg-emerald-600 hover:bg-emerald-700 active:scale-95'
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{tr('جاري الحفظ وإعادة احتساب الرصيد...', lang)}</span>
                </>
              ) : !canEdit ? (
                <>
                  <Lock className="w-4 h-4" />
                  <span>{tr('صلاحية العرض فقط (غير مصرح بالتعديل)', lang)}</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{tr('حفظ التعديلات في نفس السجل', lang)}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Proof Lightbox Preview Modal */}
      <AnimatePresence>
        {isPreviewModalOpen && proofUrl && (
          <div
            className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-xs"
            onClick={() => setIsPreviewModalOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative max-w-3xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl p-4 space-y-3"
              onClick={(e) => e.stopPropagation()}
              dir={isRtl ? 'rtl' : 'ltr'}
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <FileCheck className="w-5 h-5 text-emerald-600" />
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">
                      {tr('معاينة الوثيقة المرفقة بالعملية', lang)}
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      {proofFile
                        ? `${proofFile.name} (${formatFileSize(proofFile.size)})`
                        : tr('الوثيقة الحالية المعتمدة', lang)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsPreviewModalOpen(false)}
                  className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Viewer body */}
              <div className="rounded-xl overflow-hidden max-h-[70vh] flex items-center justify-center bg-slate-100 p-2">
                {proofUrl.startsWith('data:application/pdf') || proofUrl.toLowerCase().includes('.pdf') ? (
                  <iframe
                    src={proofUrl}
                    title={tr('وثيقة الفاتورة أو الوصل', lang)}
                    className="w-full h-[65vh] rounded-lg border-0 bg-white"
                  />
                ) : (
                  <img
                    src={proofUrl}
                    alt={tr('وصل أو فاتورة العملية', lang)}
                    className="max-h-[65vh] w-auto object-contain rounded-lg shadow-xs"
                  />
                )}
              </div>

              {/* Bottom footer */}
              <div className="flex items-center justify-between pt-2">
                <a
                  href={proofUrl}
                  target="_blank"
                  rel="noreferrer"
                  download="document_recu"
                  className="text-xs font-bold text-emerald-700 hover:underline flex items-center gap-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{tr('فتح أو تحميل الوثيقة بحجم كامل', lang)}</span>
                </a>
                <button
                  type="button"
                  onClick={() => setIsPreviewModalOpen(false)}
                  className="px-4 py-2 bg-slate-900 text-white rounded-xl font-bold text-xs hover:bg-slate-800 transition-colors"
                >
                  {tr('إغلاق المعاينة', lang)}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
