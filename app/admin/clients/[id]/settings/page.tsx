"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  ChevronLeft, Database, MessageSquare, Save, Activity,
  CheckCircle, AlertCircle, Loader2, Send, Search, PlusCircle, Check,
  ChevronDown, Type, Globe, Link2, Copy, Trash2, Edit3, X, UploadCloud,
  Mail, RefreshCw, MessageCircle, QrCode, PhoneOff, AlertTriangle
} from "lucide-react";

import {
  saveClientConfig,
  getClientConfig,
  addClientBranch,
  deleteClientBranch,
  updateBranchInfo
} from "../../../../actions/client";
import { checkWriteAccess } from "@/app/actions/auth";

import { isTemplateAllowedForIndustry } from "@/lib/industry-template-allowlist";

import {
  createMetaTemplate,
  getRecommendedTemplatesByIndustry,
  syncTemplatesToDb,
  getClientStoredTemplates,
  updateTemplateMapping,
  importSystemTemplateAction,
  uploadMetaMediaAction,
  autoConfigureMetaWebhook,
  testAocMessageAction,
  startWhatsAppEngine,
  disconnectWhatsAppEngine,
  getWhatsAppEngineStatus,
  getSystemTemplates,
  createUnofficialCustomTemplate,
  deleteUnofficialTemplate,
  testUnofficialMessageAction
} from "../../../../actions/whatsapp-actions";

import {
  getUnofficialTimelock,
  getUnofficialDelay,
  setUnofficialDelay,
  getStackpostInfo,
  saveStackpostCreds,
  disconnectStackpost,
  getStackpostStatus
} from "../../../../actions/unofficial-wa-actions";

import {
  testBrevoEmailAction,
  syncBrevoTemplates,
  getClientStoredEmailTemplates,
  updateEmailTemplateMapping,
  getRecommendedEmailTemplates,
  createBrevoTemplateAction
} from "../../../../actions/email-actions";

import {
  addManualSmsTemplateAction,
  deleteSmsTemplateAction,
  getClientStoredSmsTemplates,
  updateSmsTemplateMapping,
  getMasterSmsTemplates,
  importMasterSmsTemplateAction,
  testKaleyraSmsAction,
  createKaleyraTemplateAction,
  syncKaleyraTemplatesAction
} from "../../../../actions/sms-actions";

import { toast, Toaster } from "sonner";
import "./settings.css";
import { getTemplateVariableCounts } from "@/lib/whatsapp-utils";
import { getSystemVariables } from "../../../../actions/variable-actions";

type TabType = "branch" | "mail" | "sms" | "whatsapp" | "unofficial";

export default function ClientSettingsPage() {
  const params = useParams();
  const rawId = params?.id;
  const id = Array.isArray(rawId) ? rawId[0] : rawId;
  const formRef = useRef<HTMLFormElement>(null);

  // --- STATE MANAGEMENT ---
  const [activeTab, setActiveTab] = useState<TabType>("branch");
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testingMail, setTestingMail] = useState(false);

  const [variableOptions, setVariableOptions] = useState<any[]>([]);

  // WhatsApp State
  const [isWaVerified, setIsWaVerified] = useState(false);
  const [useAocPortal, setUseAocPortal] = useState(false);
  const [waTemplates, setWaTemplates] = useState<any[]>([]);
  const [storedTemplates, setStoredTemplates] = useState<any[]>([]);
  const [recommendedTemplates, setRecommendedTemplates] = useState<any[]>([]);
  const [creatingTemplate, setCreatingTemplate] = useState<string | null>(null);

  // Email State
  const [emailTemplates, setEmailTemplates] = useState<any[]>([]);
  const [emailMappings, setEmailMappings] = useState<Record<number, Record<string, string>>>({});
  const [syncingEmail, setSyncingEmail] = useState(false);

  const [recommendedEmailTemplates, setRecommendedEmailTemplates] = useState<any[]>([]);
  const [creatingEmailTemplate, setCreatingEmailTemplate] = useState<string | null>(null);

  // SMS State
  const [smsTemplates, setSmsTemplates] = useState<any[]>([]);
  const [smsMappings, setSmsMappings] = useState<Record<number, Record<string, string>>>({});
  const [syncingSms, setSyncingSms] = useState(false);

  const [useGlobalSms, setUseGlobalSms] = useState(true);
  const [masterSmsTemplates, setMasterSmsTemplates] = useState<any[]>([]);
  const [importingSms, setImportingSms] = useState<string | null>(null);

  const [currentSmsHeader, setCurrentSmsHeader] = useState<string>("");

  // Industry Dropdown
  const [selectedIndustry, setSelectedIndustry] = useState<string>("");

  // Custom Template Form State
  const [isCustomModalOpen, setIsCustomModalOpen] = useState(false);
  const [customTemplateName, setCustomTemplateName] = useState("");
  const [customTemplateLang, setCustomTemplateLang] = useState("en_US");
  const [customTemplateCategory, setCustomTemplateCategory] = useState("MARKETING");
  const [customTemplateHeaderType, setCustomTemplateHeaderType] = useState("NONE");
  const [customTemplateHeaderText, setCustomTemplateHeaderText] = useState("");

  // File Upload State
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploadingFile, setIsUploadingFile] = useState(false);

  const [customTemplateBody, setCustomTemplateBody] = useState("");
  const [isCreatingCustom, setIsCreatingCustom] = useState(false);

  // Search & Data State
  const [searchTerm, setSearchTerm] = useState("");
  const [storedSearchTerm, setStoredSearchTerm] = useState("");
  const [initialData, setInitialData] = useState<any>(null);
  const [systemTemplates, setSystemTemplates] = useState<any[]>([]);
  const [clientBranches, setClientBranches] = useState<any[]>([]);
  const [mappings, setMappings] = useState<Record<string, Record<string, string>>>({});
  const [hasWriteAccess, setHasWriteAccess] = useState(false);

  // Branch identity edit modal state
  const [editingBranch, setEditingBranch] = useState<any>(null);
  const [editBranchName, setEditBranchName] = useState("");
  const [editBranchPhone, setEditBranchPhone] = useState("");
  const [savingBranchEdit, setSavingBranchEdit] = useState(false);

  // Constants
  const businessTypes = ["Salon", "Gym", "Pet Clinic", "Aesthetic Clinic", "Car Detailing"];


  useEffect(() => {
    checkWriteAccess().then(setHasWriteAccess);
    async function loadVariables() {
      const res = await getSystemVariables(selectedIndustry || undefined);   // 🟢 pass industry
      if (res.success && res.variables) setVariableOptions(res.variables);   // 🟢 don't forget this line
    }
    loadVariables();
  }, [selectedIndustry]);   // 🟢 industry-dependent   // 🟢 re-fetch when industry resolves/changes

  useEffect(() => {

    if (initialData?.kaleyra_sender_id) {
      setCurrentSmsHeader(initialData.kaleyra_sender_id);
    }
  }, [initialData?.kaleyra_sender_id]);

  const fetchPersistentConfig = async () => {
    if (!id) return;
    const result = await getClientConfig(id);
    if (result.success && result.config) {
      setInitialData(result.config);
      setClientBranches(result.branches || []);

      const isAocActive = String(result.config.use_aoc) === "1";
      if (isAocActive) {
        setUseAocPortal(true);
      }

      if (result.config.use_global_sms !== undefined) {
        setUseGlobalSms(result.config.use_global_sms);
      }

      if (result.config.waba_id && result.config.meta_token) {
        setIsWaVerified(true);
      }

      if (result.config.business_type && !selectedIndustry) {
        setSelectedIndustry(result.config.business_type);
      }

      // Prioritize Industry from Branch Info
      if (result.branches && result.branches.length > 0) {
        const firstBranchIndustry = result.branches[0].business_type;
        if (firstBranchIndustry) {
          setSelectedIndustry(firstBranchIndustry);
        }
      }
    }
    fetchStoredTemplates();
  };

  const fetchStoredTemplates = async () => {
    if (!id) return;
    const result = await getClientStoredTemplates(id);
    if (result.success) {
      setStoredTemplates(result.templates);

      const dbMappings: Record<string, Record<string, string>> = {};
      result.templates.forEach((t: any) => {
        if (t.mappings) {
          dbMappings[t.id] = typeof t.mappings === 'string' ? JSON.parse(t.mappings) : t.mappings;
        }
      });
      setMappings(dbMappings);
    }

    // Fetch System Templates for Unofficial WA
    const sysResult = await getSystemTemplates();
    if (sysResult.success && sysResult.templates) {
      setSystemTemplates(sysResult.templates);
    }
  };

  const fetchStoredSmsTemplates = async () => {
    if (!id) return;
    try {
      const result = await getClientStoredSmsTemplates(id as string);
      if (result.success && result.templates) {
        setSmsTemplates(result.templates);
        const dbSmsMappings: Record<number, Record<string, string>> = {};
        result.templates.forEach((t: any) => {
          if (t.mappings) {
            dbSmsMappings[t.id] = typeof t.mappings === 'string' ? JSON.parse(t.mappings) : t.mappings;
          }
        });
        setSmsMappings(dbSmsMappings);
      }
    } catch (e) {
      console.warn("SMS tables might not exist yet.");
    }
  };

  useEffect(() => {
    async function loadMasterSms() {
      if (activeTab === "sms") {
        const result = await getMasterSmsTemplates();
        if (result.success && result.templates) {
          setMasterSmsTemplates(result.templates);
        }
      }
    }
    loadMasterSms();
  }, [activeTab]);

  useEffect(() => {
    async function loadRecommendedEmail() {
      if (activeTab === "mail") {
        const result = await getRecommendedEmailTemplates();
        if (result.success && result.templates) {
          setRecommendedEmailTemplates(result.templates);
        }
      }
    }
    loadRecommendedEmail();
  }, [activeTab]);

  async function handleCreateEmailTemplate(tmpl: any) {
    if (!id) return;
    setCreatingEmailTemplate(tmpl.name);

    const result = await createBrevoTemplateAction(id as string, tmpl);

    if (result.success) {
      toast.success(`Template '${tmpl.name}' created in Brevo!`);

      const tenant = await getClientConfig(id as string);
      if (tenant.success && tenant.config?.brevo_api_key) {
        setSyncingEmail(true);
        await syncBrevoTemplates(id as string, tenant.config.brevo_api_key);
        await fetchStoredEmailTemplates();
        setSyncingEmail(false);
      }
    } else {
      toast.error(result.error);
    }

    setCreatingEmailTemplate(null);
  }

  const fetchStoredEmailTemplates = async () => {
    if (!id) return;
    const result = await getClientStoredEmailTemplates(id as string);
    if (result.success && result.templates) {
      setEmailTemplates(result.templates);

      const dbEmailMappings: Record<number, Record<string, string>> = {};
      result.templates.forEach((t: any) => {
        if (t.mappings) {
          dbEmailMappings[t.id] = typeof t.mappings === 'string' ? JSON.parse(t.mappings) : t.mappings;
        }
      });
      setEmailMappings(dbEmailMappings);
    }
  };

  useEffect(() => {
    fetchPersistentConfig();
    fetchStoredEmailTemplates();
    fetchStoredSmsTemplates();
  }, [id]);

  useEffect(() => {
    async function loadRecommended() {
      if (activeTab === "whatsapp" && selectedIndustry) {
        const result = await getRecommendedTemplatesByIndustry(selectedIndustry);
        if (result.success) {
          setRecommendedTemplates(result.templates || []);
        }
      }
    }
    loadRecommended();
  }, [activeTab, selectedIndustry]);

  async function handleAddBranchAndSync() {
    if (!formRef.current || !id) return;
    setSyncing(true);

    const formData = new FormData(formRef.current);
    const addResult = await addClientBranch(id, formData);

    if (!addResult.success) {
      toast.error(addResult.error);
      setSyncing(false);
      return;
    }

    const newBranch = addResult.branch;
    if (!newBranch) return;

    try {
      let baseUrl = (newBranch.website_url || "").trim();
      baseUrl = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
      const callbackUrl = `${baseUrl}automation/callback.php`;

      const postData = new URLSearchParams();
      postData.append("action", "save_automation_info");
      postData.append("branch_id", newBranch.branch_id || "");
      postData.append("client_id", id as string);
      postData.append("token", newBranch.token);
      postData.append("business_type", newBranch.business_type || "");

      const response = await fetch(`${callbackUrl}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: postData.toString()
      });

      const result = await response.json();

      if (result.status === "success") {
        toast.success("Branch Added & Synced!");
        formRef.current.reset();
      } else {
        toast.error("Handshake rejected: " + result.message);
        await deleteClientBranch(newBranch.id);
      }
    } catch (err: any) {
      toast.error("Handshake failed. Removing branch. (" + err.message + ")");
      await deleteClientBranch(newBranch.id);
    } finally {
      await fetchPersistentConfig();
      setSyncing(false);
    }
  }

  async function handleRemoveBranch(branchId: number) {
    if (!confirm("Are you sure you want to remove this branch connection? Automations for this branch will stop.")) return;
    const res = await deleteClientBranch(branchId);
    if (res.success) {
      toast.success("Branch removed.");
      setClientBranches(prev => prev.filter(b => b.id !== branchId));
    } else {
      toast.error(res.error);
    }
  }

  async function handleFetchWhatsApp() {
    if (!formRef.current || !id) return;
    setTesting(true);
    setIsWaVerified(false);

    const formData = new FormData(formRef.current);

    formData.set("use_aoc", useAocPortal ? "1" : "0");
    formData.set("use_global_sms", useGlobalSms ? "1" : "0");

    try {
      const wabaId = formData.get("whatsapp_business_id")?.toString().trim();
      const token = formData.get("whatsapp_token")?.toString().trim();

      if (!wabaId || !token) {
        toast.error("Missing WABA ID or Token.");
        setTesting(false);
        return;
      }

      if (useAocPortal) {
        const aocKey = formData.get("aoc_api_key")?.toString().trim();
        const aocPhone = formData.get("aoc_phone_number")?.toString().trim();
        if (!aocKey || !aocPhone) {
          toast.error("Missing AOC API Key or Phone Number.");
          setTesting(false);
          return;
        }
      }

      const response = await fetch(`https://graph.facebook.com/v18.0/${wabaId}/message_templates?limit=500`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await response.json();
      if (data.error) throw new Error(data.error.message);

      const templates = data.data || [];
      setWaTemplates(templates);
      setIsWaVerified(true);
      toast.success(`Synced ${templates.length} templates from Meta!`);

      await saveClientConfig(id, formData);

      if (syncTemplatesToDb && id) {
        const syncResult = await syncTemplatesToDb(id as string, templates);
        if (syncResult.success) {
          await fetchStoredTemplates();
        }
      }

    } catch (err: any) {
      setIsWaVerified(false);
      toast.error(err.message);
    } finally {
      setTesting(false);
    }
  }

  async function handleCreateTemplate(templateDef: any) {
    if (!formRef.current || !id) return;
    setCreatingTemplate(templateDef.name);

    const formData = new FormData(formRef.current);
    const wabaId = formData.get("whatsapp_business_id")?.toString().trim();
    const token = formData.get("whatsapp_token")?.toString().trim();

    try {
      // 1. Create locally first so they can map variables even if Meta fails or is slow
      const importResult = await importSystemTemplateAction(id as string, templateDef.name);
      if (importResult.success) {
        await fetchStoredTemplates(); // Refresh local list
      }

      // 2. Attempt to send to Meta
      if (!wabaId || !token) {
        toast.info("Template created locally. Connect Meta to sync for Official WA.");
        return;
      }

      const result = await createMetaTemplate(wabaId, token, templateDef);

      if (result.success) {
        toast.success(`Template '${templateDef.name}' created locally and sent to Meta!`);
        await handleFetchWhatsApp();
      } else {
        // We still consider it a "success" locally, but notify about Meta
        console.warn("Meta Creation failed, but local copy is safe:", result.error);
        toast.error("Meta API: " + result.error + " (Template saved locally for manual mapping)");
      }
    } catch (err: any) {
      toast.error("Error: " + err.message);
    } finally {
      setCreatingTemplate(null);
    }
  }

  async function handleCreateCustomTemplate() {
    if (!formRef.current) return;

    if (customTemplateCategory !== "AUTHENTICATION") {
      if (!customTemplateName.trim() || !customTemplateBody.trim()) {
        toast.error("Template name and body are required!");
        return;
      }
      if (customTemplateHeaderType === "TEXT" && !customTemplateHeaderText.trim()) {
        toast.error("Header text is required when Header Type is set to Text.");
        return;
      }
      if (["IMAGE", "VIDEO", "DOCUMENT"].includes(customTemplateHeaderType) && !selectedFile) {
        toast.error("Please select a file to upload for the media header.");
        return;
      }
    } else {
      if (!customTemplateName.trim()) {
        toast.error("Template name is required!");
        return;
      }
    }

    const formData = new FormData(formRef.current);
    const wabaId = formData.get("whatsapp_business_id")?.toString().trim();
    const token = formData.get("whatsapp_token")?.toString().trim();

    if (activeTab === "whatsapp" && (!wabaId || !token)) {
      toast.error("Missing WABA ID or Token. Sync your account first.");
      return;
    }

    setIsCreatingCustom(true);
    let finalMediaHandle = "";

    // File Upload (Only attempts to upload to Meta if it's for Official WhatsApp)
    if (activeTab === "whatsapp" && customTemplateCategory !== "AUTHENTICATION" && ["IMAGE", "VIDEO", "DOCUMENT"].includes(customTemplateHeaderType) && selectedFile) {
      setIsUploadingFile(true);
      try {
        const uploadFormData = new FormData();
        uploadFormData.append("token", token as string);
        uploadFormData.append("file", selectedFile);

        // Upload via the API route (not a Server Action) — avoids the body-size
        // limit and the "failed to forward action response" proxy issue.
        const uploadResp = await fetch("/api/meta/upload-media", {
          method: "POST",
          body: uploadFormData,
        });
        const uploadResult = await uploadResp.json().catch(() => null);

        if (!uploadResult) {
          throw new Error(uploadResp.status === 413
            ? `File too large for the server proxy (${(selectedFile.size / 1024 / 1024).toFixed(1)} MB).`
            : "Upload did not complete. Please try again.");
        }
        if (!uploadResult.success) {
          throw new Error(uploadResult.error || "Media upload to Meta failed.");
        }

        finalMediaHandle = uploadResult.handle;
      } catch (err: any) {
        toast.error("Upload Failed: " + err.message);
        setIsUploadingFile(false);
        setIsCreatingCustom(false);
        return;
      }
      setIsUploadingFile(false);
    }

    const formattedName = customTemplateName.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const components: any[] = [];

    if (customTemplateCategory === "AUTHENTICATION") {
      components.push(
        { type: "BODY", add_security_recommendation: true },
        { type: "FOOTER", code_expiration_minutes: 10 },
        { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy Code" }] }
      );
    } else {
      const getRealisticExample = (index: number) => {
        const examples = ["John", "XYZ-123", "https://easyk.in/link", "10:00 AM", "Update"];
        return examples[index % examples.length];
      };

      const bodyText = customTemplateBody.trim();
      const bodyComponent: any = { type: "BODY", text: bodyText };

      let bodyMaxVar = 0;
      const bodyMatches = bodyText.match(/{{[0-9]+}}/g);
      if (bodyMatches) {
        bodyMatches.forEach(m => {
          const num = parseInt(m.replace(/[{}]/g, ''));
          if (num > bodyMaxVar) bodyMaxVar = num;
        });
      }

      if (bodyMaxVar > 0) {
        for (let i = 1; i <= bodyMaxVar; i++) {
          if (!bodyText.includes(`{{${i}}}`)) {
            toast.error(`Missing {{${i}}} in message body! Variables must be sequential.`);
            setIsCreatingCustom(false);
            return;
          }
        }
        bodyComponent.example = {
          body_text: [Array.from({ length: bodyMaxVar }, (_, i) => getRealisticExample(i))]
        };
      }

      components.push(bodyComponent);

      if (customTemplateHeaderType === "TEXT") {
        const headerText = customTemplateHeaderText.trim();
        const headerComponent: any = { type: "HEADER", format: "TEXT", text: headerText };

        let headerMaxVar = 0;
        const headerMatches = headerText.match(/{{[0-9]+}}/g);
        if (headerMatches) {
          headerMatches.forEach(m => {
            const num = parseInt(m.replace(/[{}]/g, ''));
            if (num > headerMaxVar) headerMaxVar = num;
          });
          if (headerMaxVar > 1) {
            toast.error("Meta limits Header text to only ONE variable: {{1}}.");
            setIsCreatingCustom(false);
            return;
          }
        }

        if (headerMaxVar === 1) {
          headerComponent.example = { header_text: ["Alert"] };
        }
        components.push(headerComponent);
      }
      else if (["IMAGE", "VIDEO", "DOCUMENT"].includes(customTemplateHeaderType)) {
        const headerComponent: any = { type: "HEADER", format: customTemplateHeaderType };
        if (finalMediaHandle) {
          headerComponent.example = { header_handle: [finalMediaHandle] };
        }
        components.push(headerComponent);
      }
      else if (customTemplateHeaderType === "LOCATION") {
        components.push({ type: "HEADER", format: "LOCATION" });
      }
    }

    const payload = {
      name: formattedName,
      language: customTemplateLang,
      category: customTemplateCategory,
      components: components
    };

    try {
      if (activeTab === "whatsapp") {
        // 🟢 OFFICIAL WA: Send to Meta API
        const result = await createMetaTemplate(wabaId as string, token as string, payload);
        if (result.success) {
          toast.success(`Template '${formattedName}' successfully sent to Meta for approval!`);
          await handleFetchWhatsApp();
        } else {
          throw new Error(result.error);
        }
      } else {
        // 🟢 UNOFFICIAL WA: Save Directly to Database
        const result = await createUnofficialCustomTemplate(id as string, payload);
        if (result.success) {
          toast.success(`Custom Template '${formattedName}' saved for Unofficial WA!`);
          await fetchStoredTemplates();
        } else {
          throw new Error(result.error);
        }
      }

      // Cleanup Modal
      setCustomTemplateName("");
      setCustomTemplateBody("");
      setCustomTemplateHeaderText("");
      setSelectedFile(null);
      setCustomTemplateHeaderType("NONE");
      setIsCustomModalOpen(false);

    } catch (err: any) {
      toast.error("Failed to create template: " + err.message);
    } finally {
      setIsCreatingCustom(false);
    }
  }


  async function handleSendTestMessage(template: any) {
    if (!formRef.current) return;
    const formData = new FormData(formRef.current);

    const phoneId = formData.get("whatsapp_phone_id")?.toString().trim();
    const token = formData.get("whatsapp_token")?.toString().trim();
    const aocKey = formData.get("aoc_api_key")?.toString().trim();
    const aocPhone = formData.get("aoc_phone_number")?.toString().trim();

    const rawRecipient = prompt("Enter test phone number (with country code):");
    if (!rawRecipient) return;

    let cleanedPhone = rawRecipient.replace(/\D/g, '');
    let testRecipient = cleanedPhone;
    if (cleanedPhone.length === 10) {
      testRecipient = `91${cleanedPhone}`;
    } else if (cleanedPhone.length === 11 && cleanedPhone.startsWith("0")) {
      testRecipient = `91${cleanedPhone.substring(1)}`;
    }

    const toastId = toast.loading(`Sending test to ${testRecipient}...`);

    try {
      // 🟢 1. UNOFFICIAL ENGINE TESTING
      if (activeTab === "unofficial") {
        const componentsJson = typeof template.components === 'string' ? JSON.parse(template.components) : template.components;
        const bodyText = componentsJson.find((c: any) => c.type === "BODY")?.text || "";

        let compiledText = bodyText;
        const matches = compiledText.match(/{{[0-9]+}}/g) || [];
        matches.forEach((m: string) => { compiledText = compiledText.replace(m, 'TEST_DATA'); });

        const res = await testUnofficialMessageAction(String(id), testRecipient, compiledText);
        if (!res.success) throw new Error(res.error || "Unofficial Engine Failed");

      }
      // 🟢 2. OFFICIAL AOC PORTAL TESTING
      else if (useAocPortal) {
        if (!aocKey || !aocPhone) throw new Error("Missing AOC credentials");
        const res = await testAocMessageAction(aocKey, aocPhone, testRecipient, template);
        if (!res.success) throw new Error(res.error);
      }
      // 🟢 3. OFFICIAL META API TESTING
      else {
        if (!phoneId || !token) throw new Error("Missing Meta credentials");

        const components: any[] = [];
        if (template.category === "AUTHENTICATION") {
          components.push({
            type: "body",
            parameters: [{ type: "text", text: "123456" }]
          });
          components.push({
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: "123456" }]
          });
        } else {
          const headerComp = template.components.find((c: any) => c.type === "HEADER");
          if (headerComp && headerComp.format === "TEXT") {
            const headerVarCount = (headerComp.text?.match(/{{[0-9]+}}/g) || []).length;
            if (headerVarCount > 0) {
              components.push({
                type: "header",
                parameters: Array.from({ length: headerVarCount }, (_, i) => ({
                  type: "text",
                  text: `HeaderTest_${i + 1}`
                }))
              });
            }
          }

          const bodyComp = template.components.find((c: any) => c.type === "BODY");
          if (bodyComp) {
            const varCount = (bodyComp.text?.match(/{{[0-9]+}}/g) || []).length;
            if (varCount > 0) {
              components.push({
                type: "body",
                parameters: Array.from({ length: varCount }, (_, i) => ({
                  type: "text",
                  text: `BodyTest_${i + 1}`
                }))
              });
            }
          }
        }

        const response = await fetch(`https://graph.facebook.com/v18.0/${phoneId}/messages`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: testRecipient,
            type: "template",
            template: {
              name: template.name,
              language: { code: template.language || "en_US" },
              components: components
            }
          }),
        });

        const data = await response.json();
        if (data.error) throw new Error(data.error.message);
      }

      toast.success(`Test message sent successfully to ${testRecipient}!`, { id: toastId });
    } catch (err: any) {
      toast.error("Error: " + err.message, { id: toastId });
    }
  }

  async function handleTestSmsMessage(template: any) {
    if (!id) return;
    const rawRecipient = prompt("Enter test phone number (with country code):");
    if (!rawRecipient) return;

    let cleanedPhone = rawRecipient.replace(/\D/g, '');
    let testRecipient = cleanedPhone;
    if (cleanedPhone.length === 10) {
      testRecipient = `91${cleanedPhone}`;
    } else if (cleanedPhone.length === 11 && cleanedPhone.startsWith("0")) {
      testRecipient = `91${cleanedPhone.substring(1)}`;
    }

    let testMessage = template.content;
    const matches = testMessage.match(/{#[a-zA-Z0-9_]+#}/g) || [];
    matches.forEach((m: string) => {
      testMessage = testMessage.replace(m, 'TEST');
    });

    const toastId = toast.loading(`Sending SMS test to ${testRecipient}...`);
    try {
      const res = await testKaleyraSmsAction(id as string, testRecipient, testMessage, template.dlt_id);
      if (res.success) {
        toast.success("Test SMS sent successfully!", { id: toastId });
      } else {
        toast.error("Failed: " + res.error, { id: toastId });
      }
    } catch (err: any) {
      toast.error("Error: " + err.message, { id: toastId });
    }
  }

  async function handleMappingChange(templateId: number, varIndex: number, value: string, requiredVars: number, isSystemOverride?: boolean, systemTmpl?: any) {
    let targetId = templateId;

    if (isSystemOverride && systemTmpl) {
      const existingClone = storedTemplates.find(
        t => t.tenant_id && (t.name === systemTmpl.name || t.name === `u_${systemTmpl.name}`)
      );

      if (existingClone) {
        targetId = existingClone.id;
      } else {
        const cloneResult = await createUnofficialCustomTemplate(id as string, {
          name: systemTmpl.name,
          language: systemTmpl.language || "en",
          category: systemTmpl.category || "UTILITY",
          components: typeof systemTmpl.components === "string"
            ? JSON.parse(systemTmpl.components)
            : systemTmpl.components,
        });

        if (!cloneResult.success) {
          toast.error("Could not create a client-specific copy to save mapping.");
          return;
        }

        const refreshed = await getClientStoredTemplates(id as string);
        const newClone = refreshed.templates?.find((t: any) => (t.name === systemTmpl.name || t.name === `u_${systemTmpl.name}`) && t.tenant_id);

        if (!newClone) {
          toast.error("Clone created but could not locate it. Try again.");
          return;
        }

        targetId = newClone.id;
        await fetchStoredTemplates();
        toast.success(`Saved override for "${systemTmpl.name}"!`);
      }
    }

    const currentTemplateMappings = mappings[targetId] || {};
    const updatedTemplateMappings = {
      ...currentTemplateMappings,
      [String(varIndex)]: value,
    };

    const mappedVarsCount = Object.values(updatedTemplateMappings).filter(Boolean).length;
    const isMappedStatus = mappedVarsCount === requiredVars ? 1 : 0;

    setMappings((prev) => ({
      ...prev,
      [targetId]: updatedTemplateMappings,
      ...(isSystemOverride && targetId !== templateId ? { [templateId]: updatedTemplateMappings } : {}),
    }));

    setStoredTemplates((current) =>
      current.map((t) =>
        t.id === targetId
          ? { ...t, is_mapped: isMappedStatus, mappings: updatedTemplateMappings }
          : t
      )
    );

    updateTemplateMapping(targetId, updatedTemplateMappings, isMappedStatus);
  }

  function handleEmailMappingChange(templateId: number, varName: string, value: string) {
    const currentMappings = emailMappings[templateId] || {};
    const updatedMappings = {
      ...currentMappings,
      [varName]: value,
    };

    setEmailMappings(prev => ({
      ...prev,
      [templateId]: updatedMappings,
    }));

    const tmpl = emailTemplates.find(t => t.id === templateId);
    if (tmpl) {
      const vars = JSON.parse(tmpl.variables || "[]");
      const requiredVars = vars.length;

      const mappedVarsCount = vars.filter((v: string) => {
        const val = updatedMappings[v];
        return val && val.trim() !== "";
      }).length;

      const isMappedStatus = mappedVarsCount === requiredVars ? 1 : 0;

      setEmailTemplates(current => current.map(t =>
        t.id === templateId ? { ...t, is_mapped: isMappedStatus, mappings: updatedMappings } : t
      ));

      updateEmailTemplateMapping(templateId, updatedMappings, isMappedStatus);
    }
  }

  function handleSmsMappingChange(templateId: number, varIndex: number, value: string, requiredVars: number) {
    const currentMappings = smsMappings[templateId] || {};
    const updatedMappings = {
      ...currentMappings,
      [String(varIndex)]: value,
    };

    const mappedVarsCount = Object.values(updatedMappings).filter(Boolean).length;
    const isMappedStatus = mappedVarsCount === requiredVars ? 1 : 0;

    setSmsMappings((prev) => ({
      ...prev,
      [templateId]: updatedMappings,
    }));

    setSmsTemplates((current) =>
      current.map((t) =>
        t.id === templateId
          ? { ...t, is_mapped: isMappedStatus, mappings: updatedMappings }
          : t
      )
    );

    updateSmsTemplateMapping(templateId, updatedMappings, isMappedStatus);
  }

  async function handleSave() {
    if (!formRef.current || !id) return;
    const formData = new FormData(formRef.current);

    formData.set("use_aoc", useAocPortal ? "1" : "0");
    formData.set("use_global_sms", useGlobalSms ? "1" : "0");

    setSaving(true);
    await saveClientConfig(id, formData);
    toast.success("Saved.");
    setSaving(false);
  }

  async function handleTestMail() {
    if (!formRef.current || !id) return;
    const formData = new FormData(formRef.current);
    const apiKey = formData.get("brevo_api_key")?.toString().trim();
    const senderEmail = formData.get("brevo_sender_email")?.toString().trim();
    const senderName = formData.get("brevo_sender_name")?.toString().trim();

    if (!apiKey || !senderEmail) {
      toast.error("API Key and Sender Email are required.");
      return;
    }

    const testRecipient = prompt("Enter an email address to send the test to:");
    if (!testRecipient) return;

    setTestingMail(true);
    await saveClientConfig(id, formData);

    const res = await testBrevoEmailAction(apiKey, senderEmail, senderName || "Test", testRecipient);
    if (res.success) toast.success("Test email sent successfully!");
    else toast.error("Failed: " + res.error);

    setTestingMail(false);
  }

  const filteredTemplates = useMemo(() => {
    return waTemplates.filter(tmpl => tmpl.name.toLowerCase().includes(searchTerm.toLowerCase()));
  }, [waTemplates, searchTerm]);

  // 🟢 Curated recommended templates (Official WA "Industry Templates")
  const filteredRecommendedTemplates = useMemo(() => {
    if (!selectedIndustry) return recommendedTemplates;
    return recommendedTemplates.filter((t) =>
      isTemplateAllowedForIndustry(selectedIndustry, t.name)
    );
  }, [recommendedTemplates, selectedIndustry]);

  // 🟢 Curated system templates (Unofficial WA)
  const filteredSystemTemplates = useMemo(() => {
    if (!selectedIndustry) return systemTemplates;
    return systemTemplates.filter((t) =>
      isTemplateAllowedForIndustry(selectedIndustry, t.name)
    );
  }, [systemTemplates, selectedIndustry]);

  // 🟢 FIXED: The spread order is flipped so the UI prioritizes the User's Clone over the System Template!
  const filteredStoredTemplates = useMemo(() => {
    const combined = [...systemTemplates, ...storedTemplates];
    const unique = Array.from(new Map(combined.map(item => {
      const cleanName = item.name.toLowerCase().startsWith('u_') ? item.name.toLowerCase().substring(2) : item.name.toLowerCase();
      return [cleanName, item];
    })).values());

    // 🟢 keep all client-owned (tenant_id) templates; curate the shared system ones
    const industryScoped = unique.filter(tmpl =>
      !!tmpl.tenant_id || isTemplateAllowedForIndustry(selectedIndustry, tmpl.name)
    );

    if (activeTab === "unofficial") {
      return industryScoped.filter(tmpl =>
        (tmpl.category === "UNOFFICIAL_CUSTOM" || !tmpl.tenant_id || systemTemplates.some(st => st.name === tmpl.name)) &&
        tmpl.name.toLowerCase().includes(storedSearchTerm.toLowerCase())
      );
    }

    // For Official WhatsApp
    return industryScoped.filter(tmpl => {
      const isOfficial = tmpl.category !== "UNOFFICIAL_CUSTOM";
      const matchesSearch = tmpl.name.toLowerCase().includes(storedSearchTerm.toLowerCase());
      if (!isOfficial || !matchesSearch) return false;

      const isSystem = !tmpl.tenant_id;
      if (!isSystem) return true; // It's a client's own template (cloned or custom)

      // For system templates, only show if they exist in Meta (waTemplates) and are not REJECTED
      const liveTmpl = waTemplates.find(wt => wt.name.toLowerCase() === tmpl.name.toLowerCase());
      const isLive = liveTmpl && (liveTmpl.status === "APPROVED" || liveTmpl.status === "PENDING" || liveTmpl.status === "ACTIVE");

      return isLive;
    });
  }, [storedTemplates, systemTemplates, storedSearchTerm, activeTab, selectedIndustry]);


  const filteredEmailTemplates = useMemo(() => {
    return emailTemplates.filter(tmpl => tmpl.name.toLowerCase().includes(searchTerm.toLowerCase()));
  }, [emailTemplates, searchTerm]);

  const filteredSmsTemplates = useMemo(() => {
    return smsTemplates.filter(tmpl => tmpl.name.toLowerCase().includes(searchTerm.toLowerCase()));
  }, [smsTemplates, searchTerm]);

  const storedFilteredSmsTemplates = useMemo(() => {
    return smsTemplates.filter(tmpl => tmpl.name.toLowerCase().includes(storedSearchTerm.toLowerCase()));
  }, [smsTemplates, storedSearchTerm]);

  const storedFilteredEmailTemplates = useMemo(() => {
    return emailTemplates.filter(tmpl => tmpl.name.toLowerCase().includes(storedSearchTerm.toLowerCase()));
  }, [emailTemplates, storedSearchTerm]);

  const filteredMasterSmsTemplates = useMemo(() => {
    if (!currentSmsHeader) return [];

    return masterSmsTemplates.filter((tmpl: any) => {
      const tmplSender = tmpl.sender_id || tmpl.senderId || tmpl['sender id'] || tmpl.header || "";
      return tmplSender.toLowerCase() === currentSmsHeader.toLowerCase();
    });
  }, [masterSmsTemplates, currentSmsHeader]);

  const extractCleanHtmlContent = (tmpl: any) => {
    const rawContent = tmpl.htmlContent || tmpl.html_content || tmpl.textContent || tmpl.text_content;
    if (!rawContent) return null;

    const cleanText = String(rawContent)
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;nbsp;/gi, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, ' ')
      .trim();

    return cleanText || null;
  };

  if (!id) return <div className="p-10 text-center text-xs text-slate-500">Loading Configuration...</div>;

  return (
    <main className="w-full relative">
      <Toaster richColors position="top-center" />
      <div className="w-full px-6 md:px-10 py-6 max-w-[1600px] mx-auto">


        <header className="settings-header py-4">
          <div>
            <h1 className="text-xl font-bold text-slate-800">
              {initialData?.name || initialData?.business_name || "Unnamed Client"} Configuration
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              System ID: <span className="font-mono bg-slate-100 px-1 rounded">{id}</span>
            </p>
          </div>
          <div className="settings-status-badge">
            <Activity size={12} className={activeTab === 'mail' && initialData?.brevo_api_key ? "text-green-500" : isWaVerified ? "text-green-500" : "text-slate-400"} />
            {activeTab === 'mail' && initialData?.brevo_api_key ? "API Key Saved" : isWaVerified ? "Active Session" : "Setup Required"}
          </div>
        </header>

        <div className="settings-tabs-container">
          {["branch", "mail", "sms", "whatsapp", "unofficial"].map((tab) => (
            <button
              key={tab}
              onClick={() => { setActiveTab(tab as TabType); setSearchTerm(""); setStoredSearchTerm(""); }}
              className={`settings-tab-button ${activeTab === tab ? 'settings-tab-active' : ''}`}
            >
              {tab === "branch" ? "BRANCH INFO" : tab === "unofficial" ? "UNOFFICIAL WA" : tab.toUpperCase()}
            </button>
          ))}
        </div>

        <div className="settings-content-container">
          <div className="settings-content-grid">
            <form key={initialData?.id || 'loading'} ref={formRef} className="settings-form">
              <fieldset disabled={!hasWriteAccess} className={!hasWriteAccess ? "opacity-70" : ""}>

                {/* --- BRANCH INFO TAB --- */}
                {activeTab === "branch" && (
                  <div className="mb-4 pb-4">
                    <h3 className="font-bold text-[14px] text-slate-800 mb-1 flex items-center gap-2">
                      <PlusCircle size={14} className="text-blue-500" /> Connect New Branch
                    </h3>
                    <p className="text-[14px] text-slate-500 mb-4">You can connect multiple branches to the same software URL.</p>

                    <div className="settings-input-wrapper mb-3">
                      <label className="settings-input-label text-[14px] uppercase font-bold text-slate-400 flex items-center gap-2">
                        Industry
                        {selectedIndustry && (
                          <span className="text-[9px] bg-green-100 text-green-700 border border-green-200 px-1.5 py-0.5 rounded font-black normal-case">
                            Auto-filled ✓
                          </span>
                        )}
                      </label>

                      {selectedIndustry ? (
                        // ── READ-ONLY: industry was set at client creation ──────────────────
                        <div className="mt-1">
                          <input type="hidden" name="business_type" value={selectedIndustry} />
                          <div className="flex items-center justify-between w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 cursor-not-allowed select-none">
                            <div className="flex items-center gap-2.5">
                              <span className="text-lg leading-none">
                                {selectedIndustry === "Salon" ? "💇" :
                                  selectedIndustry === "Gym" ? "🏋️" :
                                    selectedIndustry === "Pet Clinic" ? "🐾" :
                                      selectedIndustry === "Aesthetic Clinic" ? "✨" :
                                        selectedIndustry === "Car Detailing" ? "🚗" :
                                          selectedIndustry === "Spa" ? "🧖" : "🏢"}
                              </span>
                              <span className="text-[13px] font-bold text-slate-700">{selectedIndustry}</span>
                            </div>
                            <span className="text-[10px] text-slate-400 font-medium italic">
                              Set at client creation
                            </span>
                          </div>
                          <p className="text-[10px] text-slate-400 mt-1 flex items-center gap-1">
                            <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>
                            To change, edit the client from the Client Directory → pencil icon.
                          </p>
                        </div>
                      ) : (
                        // ── EDITABLE fallback: no industry set yet ──────────────────────────
                        <div className="mt-1 flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-lg px-3 py-3">
                          <AlertCircle size={14} className="text-amber-500 flex-shrink-0 mt-0.5" />
                          <div>
                            <p className="text-[12px] font-bold text-amber-800">No industry selected for this client</p>
                            <p className="text-[11px] text-amber-700 mt-0.5 leading-snug">
                              Go to <strong>Client Directory</strong> → find this client → click the{" "}
                              <strong>✏ Edit</strong> icon → set the industry, then come back here to connect a branch.
                            </p>
                          </div>
                        </div>
                      )}
                    </div>


                    <InputGroup name="branch_id" label="Software Branch ID" placeholder="e.g. 101" />
                    <InputGroup name="website_url" label="Software Website URL" placeholder="https://shivsoftsindia.in/demo/" />

                    {/* Per-branch identity overrides */}
                    <div className="mt-4 mb-2 pb-1 border-b border-slate-100">
                      <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                        Branch Identity (Optional)
                      </h4>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        If filled, these override the master client values in customer-facing messages from this branch.
                      </p>
                    </div>

                    <InputGroup
                      name="branch_business_name"
                      label="Branch Business Name"
                      placeholder="e.g. Vybe Fitness — Andheri Branch (leave blank to use master)"
                    />
                    <InputGroup
                      name="branch_business_phone"
                      label="Branch Phone Number"
                      placeholder="e.g. +919876543210 (leave blank to use master)"
                    />

                    {hasWriteAccess && (
                      <button
                        type="button"
                        onClick={handleAddBranchAndSync}
                        disabled={syncing || !selectedIndustry}
                        title={!selectedIndustry ? "Select industry via Edit Client first" : undefined}
                        className={`settings-btn-primary w-full py-2.5 mt-2 flex items-center justify-center gap-2 rounded font-medium text-xs transition-colors ${!selectedIndustry
                          ? "bg-slate-200 text-slate-400 cursor-not-allowed border border-slate-200"
                          : "bg-blue-600 hover:bg-blue-700 text-white"
                          }`}
                      >
                        {syncing ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
                        {syncing ? "Connecting..." : !selectedIndustry ? "Select Industry First" : "Generate Token & Connect"}
                      </button>
                    )}
                  </div>
                )}

                {/* --- MAIL TAB (FORM ONLY) --- */}
                {activeTab === "mail" && (
                  <div className="settings-form animate-in fade-in slide-in-from-bottom-2">
                    <div className="mb-4 bg-indigo-50 border border-indigo-100 p-4 rounded-lg">
                      <h3 className="font-bold text-indigo-800 text-[14px] mb-1 flex items-center gap-2">
                        <Mail size={16} /> Brevo Integration
                      </h3>
                      <p className="text-[13px] text-indigo-600 leading-snug">
                        Enter your Brevo (v3) API credentials.
                      </p>
                    </div>

                    <InputGroup name="brevo_api_key" label="Brevo API Key (v3)" defaultValue={initialData?.brevo_api_key} placeholder="xkeysib-..." type="password" />
                    <InputGroup name="brevo_sender_email" label="Sender Email Address" defaultValue={initialData?.brevo_sender_email} placeholder="e.g. info@clientbusiness.com" />
                    <InputGroup name="brevo_sender_name" label="Sender Name" defaultValue={initialData?.brevo_sender_name} placeholder="e.g. Radhas Bridal Studio" />

                    {hasWriteAccess && (
                      <div className="flex gap-3 mt-4">
                        <button type="button" onClick={handleTestMail} disabled={testingMail} className="settings-btn-primary flex-1 flex justify-center items-center gap-2 bg-slate-200 text-slate-700 hover:bg-slate-300">
                          {testingMail ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Test Email
                        </button>

                        <button type="button" disabled={syncingEmail} className="settings-btn-success flex-1 flex justify-center items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white"
                          onClick={async () => {
                            if (!formRef.current) return;
                            const key = new FormData(formRef.current).get("brevo_api_key")?.toString();
                            if (!key) return toast.error("Save API Key first!");
                            setSyncingEmail(true);

                            const res = await syncBrevoTemplates(id as string, key);
                            if (res.success) {
                              toast.success(`Synced ${res.count} templates!`);
                              await fetchStoredEmailTemplates();
                            } else {
                              toast.error(res.error);
                            }
                            setSyncingEmail(false);
                          }}
                        >
                          {syncingEmail ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Sync Templates
                        </button>
                      </div>
                    )}

                    {/* RECOMMENDED EMAIL TEMPLATES UI */}
                    <div className="mt-6 pt-6 border-t border-slate-200">
                      <div className="flex justify-between items-center mb-4">
                        <h4 className="font-bold text-indigo-800 text-[14px] flex items-center gap-2">
                          <Mail size={14} /> Recommended Email Templates
                        </h4>
                        {recommendedEmailTemplates.length > 0 && (
                          <span className="text-[9px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded font-bold">
                            {recommendedEmailTemplates.length} templates
                          </span>
                        )}
                      </div>

                      <div className="space-y-2 max-h-[350px] overflow-y-auto pr-1">
                        {recommendedEmailTemplates.length === 0 ? (
                          <p className="text-[14px] text-slate-400">Loading recommended templates...</p>
                        ) : (
                          recommendedEmailTemplates.map((tmpl) => {
                            const exists = emailTemplates.some(t => t.name.toLowerCase() === tmpl.name.toLowerCase());

                            return (
                              <div key={tmpl.name} className="flex flex-col bg-slate-50 p-2.5 rounded-lg border border-slate-200 gap-2">
                                <div className="flex justify-between items-start">
                                  <div>
                                    <p className="text-xs font-bold text-slate-800">{tmpl.subject}</p>
                                    <p className="text-[9px] text-slate-400 font-mono">{tmpl.name.toLowerCase()}</p>
                                  </div>
                                  {exists ? (
                                    <span className="text-[9px] font-bold text-green-600 bg-green-100 px-1.5 py-0.5 rounded flex items-center gap-1">
                                      <Check size={10} /> Added
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleCreateEmailTemplate(tmpl)}
                                      disabled={creatingEmailTemplate === tmpl.name}
                                      className="text-[9px] font-bold bg-indigo-600 hover:bg-indigo-700 text-white px-2 py-1 rounded flex items-center gap-1 transition-colors"
                                    >
                                      {creatingEmailTemplate === tmpl.name ? <Loader2 size={10} className="animate-spin" /> : <PlusCircle size={10} />}
                                      Create in Brevo
                                    </button>
                                  )}
                                </div>
                                <div
                                  className="text-[14px] text-slate-600 bg-white p-1.5 rounded border border-slate-100 leading-snug line-clamp-3"
                                  dangerouslySetInnerHTML={{ __html: tmpl.html_content }}
                                />
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                  </div>
                )}

                {/* --- SMS TAB --- */}
                {activeTab === "sms" && (
                  <div className="settings-form animate-in fade-in slide-in-from-bottom-2">

                    {/* --- GLOBAL CREDENTIALS TOGGLE --- */}
                    <div className="mb-4 bg-slate-50 border border-slate-200 p-4 rounded-lg">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          name="use_global_sms"
                          value="1"
                          checked={useGlobalSms}
                          onChange={async (e) => {
                            const isChecked = e.target.checked;
                            setUseGlobalSms(isChecked);
                            if (formRef.current) {
                              const formData = new FormData(formRef.current);
                              formData.set("use_aoc", useAocPortal ? "1" : "0");
                              formData.set("use_global_sms", isChecked ? "1" : "0");
                              await saveClientConfig(id as string, formData);
                            }
                          }}
                          className="w-4 h-4 text-sky-600 rounded focus:ring-sky-500 cursor-pointer"
                        />
                        <span className="text-[14px] font-bold text-slate-700">Use Master SaaS Kaleyra Account</span>
                      </label>
                      <p className="text-[12px] text-slate-500 mt-1 ml-6">
                        Enable this to use the global API Key stored in System Settings. The client only needs to provide their approved Sender ID.
                      </p>
                    </div>

                    <fieldset disabled={!hasWriteAccess}>
                      {/* --- GLOBAL CREDENTIALS TOGGLE --- */}
                      <div className="mb-4 bg-slate-50 border border-slate-200 p-4 rounded-lg">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            name="use_global_sms"
                            value="1"
                            checked={useGlobalSms}
                            onChange={async (e) => {
                              const isChecked = e.target.checked;
                              setUseGlobalSms(isChecked);
                              if (formRef.current) {
                                const formData = new FormData(formRef.current);
                                formData.set("use_aoc", useAocPortal ? "1" : "0");
                                formData.set("use_global_sms", isChecked ? "1" : "0");
                                await saveClientConfig(id as string, formData);
                              }
                            }}
                            className="w-4 h-4 text-sky-600 rounded focus:ring-sky-500 cursor-pointer"
                          />
                          <span className="text-[14px] font-bold text-slate-700">Use Master SaaS Kaleyra Account</span>
                        </label>
                        <p className="text-[12px] text-slate-500 mt-1 ml-6">
                          Enable this to use the global API Key stored in System Settings. The client only needs to provide their approved Sender ID.
                        </p>
                      </div>

                      {/* --- SYNC HEADER SECTION --- */}
                      <div className="mb-4 bg-sky-50 border border-sky-100 p-4 rounded-lg flex justify-between items-center">
                        <div>
                          <h3 className="font-bold text-sky-800 text-[14px] mb-1 flex items-center gap-2">
                            <MessageCircle size={16} /> SMS Integration (Kaleyra)
                          </h3>
                          <p className="text-[12px] text-sky-600">Connect to Kaleyra and sync your approved DLT templates.</p>
                        </div>

                        <button
                          type="button"
                          disabled={syncingSms}
                          className="settings-btn-success flex items-center gap-2 bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 rounded text-xs font-bold transition-colors"
                          onClick={async () => {
                            if (formRef.current) {
                              const formData = new FormData(formRef.current);
                              formData.set("use_aoc", useAocPortal ? "1" : "0");
                              formData.set("use_global_sms", useGlobalSms ? "1" : "0");
                              await saveClientConfig(id as string, formData);
                            }

                            setSyncingSms(true);
                            const toastId = toast.loading("Fetching templates from Kaleyra...");

                            const res = await syncKaleyraTemplatesAction(id as string);

                            if (res.success) {
                              toast.success(`Successfully synced ${res.count} templates!`, { id: toastId });
                              await fetchStoredSmsTemplates();
                            } else {
                              toast.error(res.error, { id: toastId });
                            }
                            setSyncingSms(false);
                          }}
                        >
                          {syncingSms ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                          Sync Kaleyra Templates
                        </button>
                      </div>

                      <div className={useGlobalSms ? "opacity-50 pointer-events-none hidden" : "block animate-in fade-in"}>
                        <InputGroup name="kaleyra_sid" label="Kaleyra SID" defaultValue={initialData?.kaleyra_sid} placeholder="e.g. HX..." />
                        <InputGroup name="kaleyra_api_key" label="Kaleyra API Key" defaultValue={initialData?.kaleyra_api_key} type="password" />
                      </div>

                      {useGlobalSms ? (
                        <div className="settings-input-wrapper mb-3 animate-in fade-in">
                          <label className="settings-input-label block text-xs font-bold text-slate-600 mb-1">Approved Sender ID (Header)</label>
                          <select
                            name="kaleyra_sender_id"
                            className="settings-input-field w-full text-[14px] border border-slate-300 rounded p-2 outline-none focus:border-sky-500 transition-colors bg-white"
                            defaultValue={initialData?.kaleyra_sender_id || ""}
                            onChange={async (e) => {
                              const val = e.target.value;
                              setCurrentSmsHeader(val);
                              if (formRef.current) {
                                const formData = new FormData(formRef.current);
                                formData.set("use_aoc", useAocPortal ? "1" : "0");
                                formData.set("use_global_sms", useGlobalSms ? "1" : "0");
                                formData.set("kaleyra_sender_id", val);
                                await saveClientConfig(id as string, formData);
                                toast.success("Sender ID updated in backend!");
                              }
                            }}
                          >
                            <option value="" disabled>Select Master Sender ID...</option>
                            <optgroup label="Promotional">
                              <option value="603314">603314 (Promotional)</option>
                            </optgroup>
                            <optgroup label="Transactional">
                              <option value="CARSOF">CARSOF (Car Spa)</option>
                              <option value="PETSOF">PETSOF (Pet Clinic)</option>
                              <option value="SknSof">SknSof (Skin/Aesthetic)</option>
                              <option value="SVGymm">SVGymm (Gym/Fitness)</option>
                              <option value="SVSaln">SVSaln (Salon)</option>
                            </optgroup>
                          </select>
                        </div>
                      ) : (
                        <InputGroup
                          name="kaleyra_sender_id"
                          label="Approved Sender ID (Header)"
                          defaultValue={initialData?.kaleyra_sender_id}
                          placeholder="e.g. EASYAT"
                          onChange={(e: any) => setCurrentSmsHeader(e.target.value)}
                          onBlur={async (e: any) => {
                            if (formRef.current && e.target.value) {
                              const formData = new FormData(formRef.current);
                              formData.set("use_aoc", useAocPortal ? "1" : "0");
                              formData.set("use_global_sms", useGlobalSms ? "1" : "0");
                              await saveClientConfig(id as string, formData);
                              toast.success("Sender ID updated in backend!");
                            }
                          }}
                        />
                      )}
                    </fieldset>

                    {/* --- MASTER LIBRARY IMPORT UI --- */}
                    <div className="mt-6 pt-6 border-t border-slate-200">
                      <div className="flex justify-between items-center mb-4">
                        <h4 className="font-bold text-sky-800 text-[14px] flex items-center gap-2">
                          <Database size={14} /> Recommended SMS Templates
                        </h4>
                        {filteredMasterSmsTemplates.length > 0 && (
                          <span className="text-[9px] bg-sky-100 text-sky-700 px-1.5 py-0.5 rounded font-bold">
                            {filteredMasterSmsTemplates.length} templates
                          </span>
                        )}
                      </div>

                      <div className="space-y-2 max-h-[350px] overflow-y-auto pr-1">
                        {!currentSmsHeader ? (
                          <p className="text-[14px] text-slate-400 border border-dashed border-slate-200 bg-slate-50 p-4 rounded text-center">
                            Please select or enter an <strong>Approved Sender ID</strong> above to see recommended templates.
                          </p>
                        ) : filteredMasterSmsTemplates.length === 0 ? (
                          <p className="text-[14px] text-slate-400 border border-dashed border-slate-200 bg-slate-50 p-4 rounded text-center">
                            No recommended templates found for the sender ID <strong className="text-slate-600">"{currentSmsHeader}"</strong>.
                          </p>
                        ) : (
                          filteredMasterSmsTemplates.map((tmpl: any) => {
                            const exists = smsTemplates.some(t => t.name.toLowerCase() === tmpl.name.toLowerCase());

                            return (
                              <div key={tmpl.name} className="flex flex-col bg-white p-3 rounded-lg border border-slate-200 gap-2 shadow-sm hover:border-sky-300 transition-colors">
                                <div className="flex justify-between items-start">
                                  <div>
                                    <p className="text-[13px] font-bold text-slate-800">{tmpl.name}</p>
                                    {tmpl.category && <p className="text-[9px] font-bold text-sky-600 uppercase mt-0.5">{tmpl.category}</p>}
                                  </div>
                                  {exists ? (
                                    <span className="text-[9px] font-bold text-green-600 bg-green-100 px-1.5 py-0.5 rounded flex items-center gap-1">
                                      <Check size={10} /> Added
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const dltId = window.prompt(`Enter the 19-Digit DLT ID for "${tmpl.name}":`);
                                        if (!dltId) return;

                                        setImportingSms(tmpl.name);
                                        const res = await importMasterSmsTemplateAction(id as string, tmpl, dltId);
                                        if (res.success) {
                                          toast.success(`Imported ${tmpl.name}!`);
                                          await fetchStoredSmsTemplates();
                                        } else {
                                          toast.error(res.error);
                                        }
                                        setImportingSms(null);
                                      }}
                                      disabled={importingSms === tmpl.name || !hasWriteAccess}
                                      className="text-[10px] font-bold bg-sky-100 hover:bg-sky-200 text-sky-700 px-2.5 py-1 rounded flex items-center gap-1 transition-colors"
                                    >
                                      {importingSms === tmpl.name ? <Loader2 size={10} className="animate-spin" /> : <PlusCircle size={10} />}
                                      Import
                                    </button>
                                  )}
                                </div>
                                <div className="text-[12px] text-slate-500 bg-slate-50 p-2 rounded leading-snug font-mono whitespace-pre-wrap">
                                  {tmpl.content}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                    {/* --- SUBMIT TEMPLATE TO KALEYRA & DB --- */}
                    <div className="mt-6 pt-6 border-t border-slate-200">
                      <h4 className="font-bold text-slate-400 text-[11px] uppercase tracking-wider mb-3 flex items-center gap-2">
                        <PlusCircle size={12} /> Submit Approved DLT Template
                      </h4>
                      <p className="text-[12px] text-slate-500 mb-3">
                        Once your template is approved on the Govt DLT Portal, paste the details here to sync it with Kaleyra and our database simultaneously.
                      </p>

                      <div className="space-y-3 p-4 bg-slate-50 border border-slate-200 rounded-lg">
                        <div className="grid grid-cols-2 gap-3">
                          <InputGroup name="sms_template_name" label="Template Name" placeholder="e.g. Appointment Reminder" />

                          <div className="settings-input-wrapper mb-3">
                            <label className="settings-input-label block text-xs font-bold text-slate-600 mb-1">SMS Route Type</label>
                            <select name="sms_route_type" className="settings-input-field w-full text-[14px] border border-slate-300 rounded p-2 outline-none focus:border-sky-500 bg-white">
                              <option value="TXN">Transactional (TXN)</option>
                              <option value="MKT">Marketing (MKT)</option>
                              <option value="OTP">Authentication (OTP)</option>
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <InputGroup name="sms_dlt_id" label="19-Digit DLT Template ID" placeholder="e.g. 1007161234567890123" />
                          <InputGroup name="sms_entity_id" label="19-Digit Principal Entity ID" placeholder="e.g. 1001161234567890123" />
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-slate-600 mb-1">Message Content (Use {'{#var#}'} for variables)</label>
                          <textarea
                            name="sms_content"
                            className="w-full min-h-[100px] text-[14px] border border-slate-300 rounded-lg p-2 outline-none focus:border-sky-500 resize-none"
                            placeholder="Dear {#var#}, your appointment is confirmed for {#var#}. Thanks!"
                          ></textarea>
                        </div>

                        {hasWriteAccess && (
                          <button type="button" disabled={syncingSms} className="settings-btn-success w-full mt-2 flex justify-center items-center gap-2 bg-slate-800 hover:bg-slate-900 text-white py-2 rounded font-bold transition-colors"
                            onClick={async () => {
                              if (!formRef.current) return;
                              const formData = new FormData(formRef.current);

                              formData.set("use_aoc", useAocPortal ? "1" : "0");
                              formData.set("use_global_sms", useGlobalSms ? "1" : "0");
                              await saveClientConfig(id as string, formData);

                              const name = formData.get("sms_template_name")?.toString();
                              const dltId = formData.get("sms_dlt_id")?.toString();
                              const entityId = formData.get("sms_entity_id")?.toString();
                              const content = formData.get("sms_content")?.toString();
                              const routeType = formData.get("sms_route_type")?.toString();
                              const senderId = formData.get("kaleyra_sender_id")?.toString();

                              if (!name || !dltId || !content || !senderId || !entityId) {
                                return toast.error("Missing fields. Ensure Template ID, Entity ID, Content, and Approved Sender ID are filled.");
                              }

                              setSyncingSms(true);
                              const toastId = toast.loading("Submitting to Kaleyra API...");

                              const res = await createKaleyraTemplateAction(id as string, {
                                title: name,
                                template_id: dltId,
                                entity_id: entityId,
                                message: content,
                                type: routeType || "TXN"
                              });

                              if (res.success) {
                                toast.success("Template Synced to Kaleyra & Saved!", { id: toastId });
                                const nameInput = formRef.current.querySelector('[name="sms_template_name"]') as HTMLInputElement;
                                const dltIdInput = formRef.current.querySelector('[name="sms_dlt_id"]') as HTMLInputElement;
                                const entityIdInput = formRef.current.querySelector('[name="sms_entity_id"]') as HTMLInputElement;
                                const contentInput = formRef.current.querySelector('[name="sms_content"]') as HTMLTextAreaElement;
                                if (nameInput) nameInput.value = "";
                                if (dltIdInput) dltIdInput.value = "";
                                if (entityIdInput) entityIdInput.value = "";
                                if (contentInput) contentInput.value = "";
                                await fetchStoredSmsTemplates();
                              } else {
                                toast.error(res.error || "Failed to submit to Kaleyra.", { id: toastId });
                              }
                              setSyncingSms(false);
                            }}
                          >
                            {syncingSms ? <Loader2 size={14} className="animate-spin" /> : <Globe size={14} />} Submit to Kaleyra & Save
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* --- WHATSAPP TAB --- */}
                {activeTab === "whatsapp" && (
                  <div className="settings-form animate-in fade-in slide-in-from-bottom-2">
                    <InputGroup name="business_name" label="Business Name (Overall)" defaultValue={initialData?.business_name} />

                    {/* --- AOC PORTAL TOGGLE UI --- */}
                    <div className="mb-4 bg-slate-50 border border-slate-200 p-4 rounded-lg">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          name="use_aoc"
                          value="1"
                          checked={useAocPortal}
                          onChange={(e) => setUseAocPortal(e.target.checked)}
                          className="w-4 h-4 text-blue-600 rounded focus:ring-blue-500 cursor-pointer"
                        />
                        <span className="text-[14px] font-bold text-slate-700">Use 3rd Party Provider (AOC Portal)</span>
                      </label>
                      <p className="text-[12px] text-slate-500 mt-1 ml-6">
                        Enable this to route WhatsApp messages through AOC Portal API instead of directly via Meta.
                      </p>
                    </div>

                    {/* --- ALWAYS SHOW META CREDENTIALS --- */}
                    <div className="animate-in slide-in-from-top-2 duration-200">
                      <InputGroup name="whatsapp_business_id" label="WABA ID" defaultValue={initialData?.waba_id} />
                      <InputGroup name="whatsapp_phone_id" label="Phone ID" defaultValue={initialData?.phone_number_id} />
                      <InputGroup name="whatsapp_token" label="Access Token" defaultValue={initialData?.meta_token} type="password" />
                      <InputGroup name="app_id" label="App ID" defaultValue={initialData?.app_id} />
                      <InputGroup name="app_secret" label="App Secret" defaultValue={initialData?.app_secret} type="password" />
                    </div>

                    {/* --- CONDITIONALLY SHOW AOC CREDENTIALS --- */}
                    {useAocPortal && (
                      <div className="mt-4 p-4 border border-blue-200 bg-blue-50 rounded-lg animate-in slide-in-from-top-2 duration-200">
                        <h4 className="text-xs font-bold text-blue-800 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                          <MessageSquare size={12} /> AOC Credentials
                        </h4>
                        <InputGroup name="aoc_api_key" label="AOC API Key" defaultValue={initialData?.aoc_api_key} type="password" placeholder="Paste your AOC Portal API Key here..." />
                        <InputGroup name="aoc_phone_number" label="Approved WhatsApp Sender Number" defaultValue={initialData?.aoc_phone_number} placeholder="e.g. +919876543210 (Include + and country code)" />
                      </div>
                    )}

                    {/* --- ALWAYS SYNC VIA META --- */}
                    {hasWriteAccess && (
                      <>
                        <button
                          type="button"
                          onClick={handleFetchWhatsApp}
                          className={`settings-btn-success w-full mt-4 flex justify-center gap-2 ${isWaVerified ? 'settings-btn-success-verified' : ''}`}
                        >
                          {testing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                          {testing ? "Syncing..." : "Sync Templates from Meta"}
                        </button>

                        <button
                          type="button"
                          onClick={async () => {
                            if (!formRef.current) return;
                            const formData = new FormData(formRef.current);
                            const appId = formData.get("app_id")?.toString().trim();
                            const appSecret = formData.get("app_secret")?.toString().trim();

                            if (!appId || !appSecret) {
                              toast.error("Please enter both App ID and App Secret first.");
                              return;
                            }

                            const toastId = toast.loading("Injecting Webhook to Meta...");
                            const res = await autoConfigureMetaWebhook(appId, appSecret);

                            if (res.success) {
                              toast.success(res.message, { id: toastId });
                            } else {
                              toast.error(res.error, { id: toastId });
                            }
                          }}
                          className="settings-btn-primary w-full mt-2 bg-indigo-600 hover:bg-indigo-700 text-white py-2 rounded font-bold text-[14px] flex justify-center items-center gap-2 transition-colors"
                        >
                          <Globe size={14} /> Inject Webhook to Meta
                        </button>
                      </>
                    )}

                    {/* --- ALWAYS SHOW CUSTOM TEMPLATE CREATION --- */}
                    <div className="mt-6 pt-6 border-t border-slate-200">
                      <div className="flex justify-between items-center mb-4">
                        <div className="flex items-center gap-2">
                          <PlusCircle size={14} className="text-blue-500" />
                          <div className="flex flex-col">
                            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none">Industry Templates</span>
                            <h4 className="text-[14px] font-bold text-slate-800 uppercase tracking-tight">{selectedIndustry || "SELECT INDUSTRY"}</h4>
                          </div>
                          {filteredRecommendedTemplates.length > 0 && (
                            <span className="text-[10px] bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full font-black">
                              {filteredRecommendedTemplates.length} READY
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => setIsCustomModalOpen(true)}
                          className="text-[14px] bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 px-3 py-1.5 rounded font-bold flex items-center gap-1.5 transition-colors"
                        >
                          <Edit3 size={12} /> Create Custom Template
                        </button>
                      </div>

                      <div className="space-y-2 max-h-[500px] overflow-y-auto pr-1">
                        {filteredRecommendedTemplates.length === 0 ? (
                          <p className="text-[14px] text-slate-400">Select an Industry from the dropdown above to see recommended templates.</p>
                        ) : (
                          filteredRecommendedTemplates.map((tmpl) => {
                            const exists = waTemplates.some(t => t.name.toLowerCase() === tmpl.name.toLowerCase());
                            const bodyText = tmpl.components.find((c: any) => c.type === "BODY")?.text || "";

                            return (
                              <div key={tmpl.name} className={`flex flex-col p-2.5 rounded-lg border gap-2 transition-colors bg-slate-50 border-slate-200`}>
                                {/* ── HEADER ROW ── */}
                                <div className="flex justify-between items-start">
                                  <div className="flex items-center gap-2">
                                    <div>
                                      <p className="text-xs font-bold text-slate-800">{tmpl.label}</p>
                                      <p className="text-[9px] text-slate-400 font-mono">{tmpl.name.toLowerCase()}</p>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0 ml-2">
                                    {exists ? (
                                      <span className="text-[9px] font-bold text-green-600 bg-green-100 px-1.5 py-0.5 rounded flex items-center gap-1">
                                        <Check size={10} /> Added
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleCreateTemplate(tmpl)}
                                        disabled={!!creatingTemplate}
                                        className="text-[9px] font-bold bg-blue-600 hover:bg-blue-700 text-white px-2 py-1 rounded flex items-center gap-1 transition-colors"
                                      >
                                        {creatingTemplate === tmpl.name ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
                                        Create
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* ── BODY TEXT PREVIEW ── */}
                                <div className="text-[11px] text-slate-600 bg-white p-1.5 rounded border border-slate-100 leading-snug line-clamp-3 font-mono whitespace-pre-wrap">
                                  {bodyText}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                  </div>
                )}

                {/* --- UNOFFICIAL WA TAB --- */}
                {activeTab === "unofficial" && (
                  <div className="animate-in fade-in slide-in-from-bottom-2">
                    <UnofficialWhatsAppSettings
                      clientId={id as string}
                      initialStatus={initialData?.wa_unofficial_status}
                      initialNumber={initialData?.wa_unofficial_number}
                    />

                    {/* 🟢 UPGRADED: LIVE UNOFFICIAL TEMPLATES LIST */}
                    <div className="mt-8 bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden p-6">
                      <div className="flex justify-between items-center mb-4">
                        <div>
                          <h3 className="font-bold text-[14px] text-slate-800 flex items-center gap-2">
                            <Edit3 size={14} className="text-blue-500" /> Manage Unofficial Templates
                          </h3>
                          <p className="text-[12px] text-slate-500 mt-1">
                            You don't need Meta's approval here. These are saved directly to your database.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setIsCustomModalOpen(true)}
                          className="text-[14px] bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 px-3 py-1.5 rounded font-bold flex items-center gap-1.5 transition-colors"
                        >
                          <PlusCircle size={14} /> Add Custom Template
                        </button>
                      </div>

                      {filteredSystemTemplates.length === 0 && storedTemplates.filter(t => t.category === "UNOFFICIAL_CUSTOM").length === 0 ? (
                        <EmptyState text="No templates available." />

                      ) : (
                        <div className="space-y-3 max-h-[400px] overflow-y-auto pr-1">

                          {/* Custom Stored Templates First (Filtered to only show Unofficial ones) */}
                          {storedTemplates.filter(t => t.category === "UNOFFICIAL_CUSTOM").map(tmpl => {
                            const componentsJson = typeof tmpl.components === 'string' ? JSON.parse(tmpl.components) : tmpl.components;
                            const bodyText = componentsJson.find((c: any) => c.type === "BODY")?.text || "No content";
                            return (
                              <div key={tmpl.id} className="bg-slate-50 border border-slate-200 rounded-lg p-3 group relative">
                                <div className="absolute top-2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                  <button type="button" onClick={() => handleSendTestMessage(tmpl)} className="bg-white text-blue-600 border border-blue-100 shadow-sm p-1.5 rounded hover:bg-blue-50">
                                    <Send size={12} />
                                  </button>
                                  <button type="button" onClick={async () => {
                                    if (!confirm("Delete this custom template?")) return;
                                    const res = await deleteUnofficialTemplate(tmpl.id);
                                    if (res.success) fetchStoredTemplates();
                                    else toast.error("Failed to delete.");
                                  }} className="bg-white text-red-500 border border-red-100 shadow-sm p-1.5 rounded hover:bg-red-50">
                                    <Trash2 size={12} />
                                  </button>
                                </div>

                                <div className="flex items-center gap-2 mb-2">
                                  <span className="font-bold text-[13px] text-slate-800">{tmpl.name.replace('u_', '')}</span>
                                  <span className="text-[9px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded font-bold">CUSTOM</span>
                                </div>
                                <div className="text-[12px] text-slate-600 bg-white p-2 border border-slate-100 rounded whitespace-pre-wrap pr-16">{bodyText}</div>
                              </div>
                            )
                          })}

                          {/* Then System Templates */}
                          {filteredSystemTemplates.map(tmpl => {

                            const componentsJson = typeof tmpl.components === 'string' ? JSON.parse(tmpl.components) : tmpl.components;
                            const bodyText = componentsJson.find((c: any) => c.type === "BODY")?.text || "No content";
                            return (
                              <div key={tmpl.id} className="bg-white border border-slate-200 rounded-lg p-3 opacity-80 hover:opacity-100 transition-opacity group relative">
                                <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                  <button type="button" onClick={() => handleSendTestMessage(tmpl)} className="bg-white text-blue-600 border border-blue-100 shadow-sm p-1.5 rounded hover:bg-blue-50">
                                    <Send size={12} />
                                  </button>
                                </div>
                                <div className="flex items-center gap-2 mb-2">
                                  <span className="font-bold text-[13px] text-slate-700">{tmpl.name}</span>
                                  <span className="text-[9px] bg-slate-200 text-slate-600 px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">System Default</span>
                                </div>
                                <div className="text-[12px] text-slate-500 p-2 bg-slate-50 border border-slate-100 rounded whitespace-pre-wrap pr-8">{bodyText}</div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </fieldset>
            </form>

            {/* --- RIGHT PANEL (LIVE TEMPLATES & INFO) --- */}
            <div className="settings-panel flex-1 min-w-0">
              <div className="settings-panel-header">
                <h4 className="settings-panel-title">
                  {activeTab === "branch" && <><Database size={12} /> Connected Branches</>}
                  {activeTab === "whatsapp" && <><MessageSquare size={12} /> Meta Templates (Live)</>}
                  {activeTab === "mail" && <><Mail size={12} /> Brevo Templates (Live)</>}
                  {activeTab === "sms" && <><MessageCircle size={12} /> Kaleyra Templates (Live)</>}
                  {activeTab === "unofficial" && <><MessageSquare size={12} /> Unofficial WA Info</>}
                </h4>

                {/* Search Filter for both Mail, SMS & WhatsApp tabs */}
                {["whatsapp", "mail", "sms"].includes(activeTab) && (
                  <div className="settings-search-wrapper">
                    <Search className="settings-search-icon" size={12} />
                    <input
                      type="text"
                      placeholder="Filter..."
                      className="settings-search-input"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                    />
                  </div>
                )}
              </div>

              <div className="settings-panel-content">

                {/* CONNECTED BRANCHES LIST */}
                {activeTab === "branch" && (
                  <div className="w-full">
                    {clientBranches.length === 0 ? (
                      <div className="flex flex-col items-center justify-center h-48 text-center bg-slate-50/50 rounded-lg border border-dashed border-slate-200">
                        <Link2 className="text-slate-300 mb-2" size={24} />
                        <p className="text-xs text-slate-400">No branches connected yet.</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {clientBranches.map((branch) => (
                          <div key={branch.id} className="bg-white border border-slate-200 rounded-lg p-3 shadow-sm hover:border-blue-300 transition-colors">
                            <div className="flex justify-between items-start mb-2">
                              <div>
                                <span className="text-[14px] font-bold uppercase tracking-wider text-slate-400">{branch.business_type || "Salon"}</span>
                                <h4 className="text-[14px] font-bold text-slate-800 flex items-center gap-1.5 mt-0.5">
                                  Branch ID: <span className="bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded text-xs">{branch.branch_id}</span>
                                </h4>
                              </div>
                              {hasWriteAccess && (
                                <button onClick={() => handleRemoveBranch(branch.id)} className="text-slate-400 hover:text-red-500 transition-colors p-1" title="Remove Branch">
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-600 mb-2 truncate" title={branch.website_url}>
                              🔗 {branch.website_url}
                            </div>

                            {/* Per-branch identity display */}
                            <div className="mb-2 flex flex-col gap-1">
                              <div className="flex items-center gap-2 text-[10px]">
                                <span className="font-bold text-slate-400 uppercase tracking-wider w-12 shrink-0">Name:</span>
                                {branch.business_name ? (
                                  <span className="text-slate-700 font-medium">{branch.business_name}</span>
                                ) : (
                                  <span className="italic text-slate-400">Uses master client name</span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 text-[10px]">
                                <span className="font-bold text-slate-400 uppercase tracking-wider w-12 shrink-0">Phone:</span>
                                {branch.business_phone ? (
                                  <span className="text-slate-700 font-mono">{branch.business_phone}</span>
                                ) : (
                                  <span className="italic text-slate-400">Uses master client phone</span>
                                )}
                              </div>
                              {hasWriteAccess && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingBranch(branch);
                                    setEditBranchName(branch.business_name || "");
                                    setEditBranchPhone(branch.business_phone || "");
                                  }}
                                  className="text-[10px] text-blue-600 hover:text-blue-800 hover:underline self-start mt-0.5"
                                >
                                  ✏ Edit branch identity
                                </button>
                              )}
                            </div>

                            <div className="bg-slate-50 border border-slate-200 rounded p-2 flex justify-between items-center group">
                              <div className="font-mono text-[14px] text-slate-500 truncate mr-2 flex-1">{branch.token}</div>
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(branch.token);
                                  toast.success("Token copied!");
                                }}
                                className="text-slate-400 hover:text-blue-500 opacity-0 group-hover:opacity-100 transition-all"
                              ><Copy size={12} /></button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* LIVE EMAIL TEMPLATES CARDS */}
                {activeTab === "mail" && filteredEmailTemplates.map((tmpl: any) => {
                  const vars = JSON.parse(tmpl.variables || "[]");

                  const isTmplActive = tmpl.status === 'active' || tmpl.status === 'ACTIVE' || tmpl.isActive === true || tmpl.is_active === 1 || tmpl.is_active === true;

                  const cleanHtml = extractCleanHtmlContent(tmpl);

                  return (
                    <div key={tmpl.id} className="settings-template-card">
                      <div className="settings-template-header flex items-center">
                        <span className="settings-template-name mr-2 truncate" title={tmpl.name}>{tmpl.name}</span>
                        <span className="text-[8px] px-1.5 py-0.5 rounded font-bold tracking-wider bg-indigo-50 text-indigo-600 border border-indigo-100">
                          EMAIL
                        </span>
                        <span className={`settings-template-status ml-auto ${isTmplActive ? "text-green-600" : "text-amber-600"}`}>
                          {isTmplActive ? "APPROVED" : "INACTIVE"}
                        </span>
                      </div>
                      <div className="mt-2">
                        {tmpl.subject && (
                          <p className="text-[13px] font-bold text-slate-700 mb-1 flex items-start gap-1.5">
                            <span className="bg-slate-200 text-slate-500 px-1.5 rounded text-[9px] mt-[3px] uppercase tracking-wider font-bold shrink-0">Subject</span>
                            <span className="line-clamp-2 leading-tight">{tmpl.subject}</span>
                          </p>
                        )}
                        <p className="settings-template-body mt-1">
                          {cleanHtml ? cleanHtml : "Format created inside Brevo editor."}
                        </p>
                      </div>
                      <div className="mt-2 mb-3 flex gap-2">
                        <span className="text-[9px] font-medium bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                          Expected Vars: {vars.length}
                        </span>
                      </div>
                    </div>
                  );
                })}
                {activeTab === "mail" && filteredEmailTemplates.length === 0 && !syncingEmail && <EmptyState text="No templates. Click Sync." />}

                {/* LIVE SMS TEMPLATES CARDS */}
                {activeTab === "sms" && filteredSmsTemplates.map((tmpl: any) => {
                  const varsCount = (tmpl.content?.match(/{#[a-zA-Z0-9_]+#}/g) || []).length;
                  const isTmplActive = tmpl.status === "APPROVED" || tmpl.status === "ACTIVE";

                  return (
                    <div key={tmpl.id} className="settings-template-card group relative">
                      <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={async () => {
                            if (!confirm("Delete this SMS template?")) return;
                            const res = await deleteSmsTemplateAction(tmpl.id);
                            if (res.success) {
                              toast.success("Deleted");
                              fetchStoredSmsTemplates();
                            } else {
                              toast.error(res.error);
                            }
                          }}
                          className="bg-white text-red-500 border border-red-100 shadow-sm p-1.5 rounded hover:bg-red-50"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                      <div className="settings-template-header flex items-center pr-8">
                        <span className="settings-template-name mr-2 truncate" title={tmpl.name}>{tmpl.name}</span>
                        <span className="text-[8px] px-1.5 py-0.5 rounded font-bold tracking-wider bg-sky-50 text-sky-600 border border-sky-100">
                          SMS
                        </span>
                        <span className={`settings-template-status ml-auto ${isTmplActive ? "text-green-600" : "text-amber-600"}`}>
                          {tmpl.status}
                        </span>
                      </div>
                      <div className="mt-2">
                        <p className="text-[10px] text-slate-400 font-mono mb-1">DLT ID: {tmpl.dlt_id || 'N/A'}</p>
                        <p className="settings-template-body mt-1 pr-6">
                          {tmpl.content}
                        </p>
                      </div>
                      <div className="mt-2 mb-3 flex gap-2">
                        <span className="text-[9px] font-medium bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                          Expected Vars: {varsCount}
                        </span>
                      </div>
                      {isTmplActive && (
                        <button onClick={() => handleTestSmsMessage(tmpl)} className="settings-template-btn">
                          <Send size={10} /> Test
                        </button>
                      )}
                    </div>
                  );
                })}
                {activeTab === "sms" && filteredSmsTemplates.length === 0 && !syncingSms && <EmptyState text="No templates added yet." />}

                {/* LIVE WHATSAPP TEMPLATES CARDS */}
                {activeTab === "whatsapp" && filteredTemplates.map((tmpl: any) => {
                  const counts = getTemplateVariableCounts(tmpl.components || []);
                  return (
                    <div key={tmpl.id || tmpl.name} className="settings-template-card">
                      <div className="settings-template-header flex items-center">
                        <span className="settings-template-name mr-2">{tmpl.name.toLowerCase()}</span>
                        {tmpl.language && (
                          <span className="text-[8px] px-1.5 py-0.5 rounded font-bold tracking-wider bg-slate-100 text-slate-500 mr-2 border border-slate-200">
                            {tmpl.language.toUpperCase()}
                          </span>
                        )}
                        {tmpl.category && (
                          <span className={`text-[8px] px-1.5 py-0.5 rounded font-bold tracking-wider ${tmpl.category === 'MARKETING' ? 'bg-purple-100 text-purple-700' :
                            tmpl.category === 'UTILITY' ? 'bg-blue-100 text-blue-700' :
                              'bg-slate-100 text-slate-600'
                            }`}>
                            {tmpl.category}
                          </span>
                        )}
                        <span className={`settings-template-status ml-auto ${tmpl.status === "APPROVED" ? "text-green-600" : "text-amber-600"}`}>
                          {tmpl.status}
                        </span>
                      </div>
                      {tmpl.components && tmpl.components.find((c: any) => c.type === "HEADER") && (
                        <p className="text-[14px] font-bold text-slate-700 mb-1 flex items-center gap-1">
                          <span className="bg-slate-200 px-1.5 rounded">{tmpl.components.find((c: any) => c.type === "HEADER").format} HEADER</span>
                          {tmpl.components.find((c: any) => c.type === "HEADER").text || ""}
                        </p>
                      )}
                      <p className="settings-template-body">
                        {tmpl.components && tmpl.components.find((c: any) => c.type === "BODY")?.text}
                      </p>
                      <div className="mt-2 mb-3 flex gap-2">
                        <span className="text-[9px] font-medium bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                          Vars: {counts.total}
                        </span>
                      </div>
                      {tmpl.status === "APPROVED" && (
                        <button onClick={() => handleSendTestMessage(tmpl)} className="settings-template-btn">
                          <Send size={10} /> Test
                        </button>
                      )}
                    </div>
                  );
                })}
                {activeTab === "whatsapp" && !isWaVerified && !testing && <EmptyState text="Sync WhatsApp First" />}
                {testing && <LoadingState text="Working..." />}

                {/* UNOFFICIAL INFO PANEL */}
                {activeTab === "unofficial" && (
                  <div className="p-6 bg-slate-50 border border-slate-200 rounded-lg text-[14px] text-slate-600 animate-in fade-in">
                    <h4 className="font-bold text-slate-800 mb-3 flex items-center gap-2">
                      <MessageSquare size={16} className="text-green-600" /> How Unofficial WhatsApp Works
                    </h4>
                    <ul className="list-disc pl-5 space-y-3">
                      <li>It links your personal or business WhatsApp by utilizing WhatsApp Web in the background.</li>
                      <li>You do <strong>not</strong> need to submit templates to Meta for approval.</li>
                      <li>Automations will send standard text messages directly from your linked number just like a human typing them.</li>
                      <li className="text-amber-700 bg-amber-50 p-2 rounded border border-amber-200 list-none -ml-5 mt-4">
                        <strong>⚠️ Important Warning:</strong> Avoid sending bulk marketing blasts to prevent your number from being banned by WhatsApp. Use this strictly for transactional alerts (e.g. Appointment Reminders, Receipts).
                      </li>
                    </ul>
                  </div>
                )}
              </div>
            </div>

          </div>

          {hasWriteAccess && (
            <div className="settings-save-wrapper mt-4 flex justify-end">
              <button onClick={handleSave} disabled={saving} className="settings-btn-save flex items-center gap-2">
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                {saving ? "Storing..." : "Update Local Config"}
              </button>
            </div>
          )}

          {/* SMS DATABASE MAPPING TABLE */}
          {activeTab === "sms" && smsTemplates.length > 0 && (
            <fieldset disabled={!hasWriteAccess} className={!hasWriteAccess ? "opacity-70" : ""}>
              <div className="mt-6 bg-white border border-slate-200 rounded-lg shadow-sm w-full animate-in fade-in">
                <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex justify-between items-center rounded-t-lg">
                  <h3 className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                    <Database size={13} className="text-sky-600" /> SMS Variable Mapping
                  </h3>
                  <div className="flex items-center gap-2">
                    <div className="relative flex items-center">
                      <Search className="absolute left-2 text-slate-400" size={12} />
                      <input
                        type="text"
                        placeholder="Find template..."
                        className="text-[14px] border border-slate-300 rounded pl-6 pr-2 py-1 w-48 outline-none focus:border-sky-500 transition-all bg-white"
                        value={storedSearchTerm}
                        onChange={(e) => setStoredSearchTerm(e.target.value)}
                      />
                    </div>
                    <span className="text-[14px] text-slate-500 font-medium bg-slate-200 px-1.5 py-0.5 rounded">
                      {storedFilteredSmsTemplates.length}
                    </span>
                  </div>
                </div>

                <div className="overflow-visible pb-16">
                  <table className="w-full text-left border-collapse min-w-[700px]">
                    <thead>
                      <tr className="border-b border-slate-200 bg-white text-[14px] text-slate-400 uppercase tracking-wider">
                        <th className="px-3 py-2 font-semibold w-1/4">Details</th>
                        <th className="px-3 py-2 font-semibold w-5/12">Message Content</th>
                        <th className="px-3 py-2 font-semibold w-1/3">Variables Sequence</th>
                      </tr>
                    </thead>
                    <tbody>
                      {storedFilteredSmsTemplates.map((tmpl: any) => {
                        const matches = tmpl.content?.match(/{#[a-zA-Z0-9_]+#}/g) || [];
                        const varsCount = matches.length;

                        const mappedVarsCount = Object.values(smsMappings[tmpl.id] || {}).filter(Boolean).length;
                        const isComplete = varsCount === 0 || mappedVarsCount === varsCount;

                        return (
                          <tr key={tmpl.id} className="border-b border-slate-100 hover:bg-slate-50 transition-colors">
                            <td className="px-4 py-3 align-top">
                              <div className="flex items-start gap-2">
                                <div className="mt-0.5">
                                  {isComplete ? <CheckCircle size={14} className="text-green-500" /> : <AlertCircle size={14} className="text-amber-500" />}
                                </div>
                                <div>
                                  <div className="font-bold text-[13px] text-slate-800 mb-1">{tmpl.name}</div>
                                  <div className="text-[11px] text-slate-400 font-mono mt-0.5">ID: {tmpl.id}</div>
                                </div>
                              </div>
                            </td>
                            <td className="px-3 py-2 align-top text-[14px] text-slate-600">
                              <div className="whitespace-pre-wrap leading-tight max-w-[400px]">
                                {tmpl.content}
                              </div>
                            </td>
                            <td className="px-3 py-2 align-top bg-slate-50/30">
                              {varsCount > 0 ? (
                                <div className="flex flex-col gap-2">
                                  {matches.map((matchVar: string, i: number) => {
                                    const varNum = i + 1;
                                    const currentValue = smsMappings[tmpl.id]?.[varNum] || "";
                                    return (
                                      <div key={varNum} className="flex items-center gap-3 relative group max-w-md">
                                        <span className="text-[12px] font-mono font-bold bg-sky-100 text-sky-700 px-2 py-1 rounded min-w-[80px] text-center shrink-0 border border-sky-200">
                                          {matchVar}
                                        </span>
                                        <div className="flex-1">
                                          <SearchableSelect
                                            options={variableOptions}
                                            value={currentValue}
                                            onChange={(val: string) => handleSmsMappingChange(tmpl.id, varNum, val, varsCount)}
                                            placeholder="Select Value..."
                                            disabled={!hasWriteAccess}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <span className="text-[13px] text-slate-400 italic flex items-center gap-1 mt-1">
                                  <CheckCircle size={14} className="text-green-500" /> No variables found
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </fieldset>
          )}

          {/* EMAIL MAPPING TABLE */}
          {activeTab === "mail" && emailTemplates.length > 0 && (
            <fieldset disabled={!hasWriteAccess} className={!hasWriteAccess ? "opacity-70" : ""}>
              <div className="mt-6 bg-white border border-slate-200 rounded-lg shadow-sm w-full animate-in fade-in">
                <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex justify-between items-center rounded-t-lg">
                  <h3 className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                    <Database size={13} className="text-indigo-600" /> Email Variable Mapping
                  </h3>
                  <div className="flex items-center gap-2">
                    <div className="relative flex items-center">
                      <Search className="absolute left-2 text-slate-400" size={12} />
                      <input
                        type="text"
                        placeholder="Find template..."
                        className="text-[14px] border border-slate-300 rounded pl-6 pr-2 py-1 w-48 outline-none focus:border-indigo-500 transition-all bg-white"
                        value={storedSearchTerm}
                        onChange={(e) => setStoredSearchTerm(e.target.value)}
                      />
                    </div>
                    <span className="text-[14px] text-slate-500 font-medium bg-slate-200 px-1.5 py-0.5 rounded">
                      {storedFilteredEmailTemplates.length}
                    </span>
                  </div>
                </div>

                <div className="overflow-visible pb-16">
                  <table className="w-full text-left border-collapse min-w-[700px]">
                    <thead>
                      <tr className="border-b border-slate-200 bg-white text-[14px] text-slate-400 uppercase tracking-wider">
                        <th className="px-3 py-2 font-semibold w-1/4">Details</th>
                        <th className="px-3 py-2 font-semibold w-5/12">Message Content</th>
                        <th className="px-3 py-2 font-semibold w-1/3">Brevo Variable Mapping</th>
                      </tr>
                    </thead>
                    <tbody>
                      {storedFilteredEmailTemplates.map((tmpl: any) => {
                        const vars = JSON.parse(tmpl.variables || "[]");
                        const requiredVars = vars.length;

                        const mappedVarsCount = vars.filter((v: string) => {
                          const val = emailMappings[tmpl.id]?.[v];
                          return val && val.trim() !== "";
                        }).length;

                        const isComplete = requiredVars === 0 || mappedVarsCount === requiredVars;

                        const isTmplActive = tmpl.isActive === true || tmpl.is_active === 1 || tmpl.is_active === true || tmpl.status === 'active' || tmpl.status === 'ACTIVE';

                        const cleanHtml = extractCleanHtmlContent(tmpl);

                        return (
                          <tr key={tmpl.id} className="border-b border-slate-100 hover:bg-slate-50 transition-colors">
                            <td className="px-4 py-3 align-top">
                              <div className="flex items-start gap-2">
                                <div className="mt-0.5">
                                  {isComplete ? <CheckCircle size={14} className="text-green-500" /> : <AlertCircle size={14} className="text-amber-500" />}
                                </div>
                                <div>
                                  <div className="font-bold text-[13px] text-slate-800 mb-1 flex items-center gap-1.5 flex-wrap">
                                    {tmpl.name}
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold tracking-wider ${isTmplActive ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'
                                      }`}>
                                      {isTmplActive ? 'APPROVED' : 'INACTIVE'}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-400 font-mono mt-0.5">Brevo ID: {tmpl.id}</div>
                                </div>
                              </div>
                            </td>

                            <td className="px-3 py-2 align-top text-[14px] text-slate-600">
                              <div className="whitespace-pre-wrap leading-tight max-w-[400px]">
                                {tmpl.subject && (
                                  <div className="text-slate-800 mb-1.5 flex items-start gap-1">
                                    <span className="text-[9px] uppercase text-slate-500 border border-slate-200 px-1 rounded bg-slate-100 mt-[2px] shrink-0">Subject</span>
                                    <span>{tmpl.subject}</span>
                                  </div>
                                )}
                                <div className="text-[13px] text-slate-500 bg-white p-2 rounded border border-slate-200 shadow-sm inline-block line-clamp-3">
                                  {cleanHtml ? cleanHtml : "HTML email design is managed directly inside the Brevo editor."}
                                </div>
                              </div>
                            </td>

                            <td className="px-3 py-2 align-top bg-slate-50/30">
                              {requiredVars > 0 ? (
                                <div className="flex flex-col gap-2">
                                  {vars.map((v: string) => {
                                    const currentValue = emailMappings[tmpl.id]?.[v] || "";
                                    return (
                                      <div key={v} className="flex items-center gap-3 relative group max-w-md">
                                        <span className="text-[12px] font-mono font-bold bg-indigo-100 text-indigo-700 px-2 py-1 rounded min-w-[80px] text-center shrink-0 border border-indigo-200">
                                          {`{{params.${v}}}`}
                                        </span>
                                        <div className="flex-1">
                                          <SearchableSelect
                                            options={variableOptions}
                                            value={currentValue}
                                            onChange={(val: string) => handleEmailMappingChange(tmpl.id, v, val)}
                                            placeholder="Select Value..."
                                            disabled={!hasWriteAccess}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <span className="text-[13px] text-slate-400 italic flex items-center gap-1 mt-1">
                                  <CheckCircle size={14} className="text-green-500" /> No variables found in Brevo template
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </fieldset>
          )}

          {/* --- DATABASE MAPPING TABLE (WHATSAPP & UNOFFICIAL) --- */}
          {(activeTab === "whatsapp" || activeTab === "unofficial") && (
            <fieldset disabled={!hasWriteAccess} className={!hasWriteAccess ? "opacity-70" : ""}>
              <div className="mt-6 bg-white border border-slate-200 rounded-lg shadow-sm w-full animate-in fade-in">
                <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex justify-between items-center rounded-t-lg">
                  <h3 className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                    <Database size={13} className="text-blue-500" /> Database Mapping {activeTab === "unofficial" && "(Unofficial)"}
                  </h3>
                  <div className="flex items-center gap-2">
                    <div className="relative flex items-center">
                      <Search className="absolute left-2 text-slate-400" size={12} />
                      <input
                        type="text"
                        placeholder="Find template..."
                        className="text-[14px] border border-slate-300 rounded pl-6 pr-2 py-1 w-48 outline-none focus:border-blue-500 transition-all bg-white"
                        value={storedSearchTerm}
                        onChange={(e) => setStoredSearchTerm(e.target.value)}
                      />
                    </div>
                    <span className="text-[14px] text-slate-500 font-medium bg-slate-200 px-1.5 py-0.5 rounded">
                      {filteredStoredTemplates.length}
                    </span>
                  </div>
                </div>

                <div className="overflow-visible pb-16">
                  <table className="w-full text-left border-collapse min-w-[700px]">
                    <thead>
                      <tr className="border-b border-slate-200 bg-white text-[14px] text-slate-400 uppercase tracking-wider">
                        <th className="px-3 py-2 font-semibold w-1/4">Details</th>
                        <th className="px-3 py-2 font-semibold w-5/12">Message Content</th>
                        <th className="px-3 py-2 font-semibold w-1/3">Variable Mapping</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredStoredTemplates.map((tmpl: any) => {
                        const componentsJson = typeof tmpl.components === 'string' ? JSON.parse(tmpl.components) : tmpl.components;
                        const counts = getTemplateVariableCounts(componentsJson || []);
                        const isSystem = !tmpl.tenant_id; // Check if it's a global system template

                        const headerComp = (componentsJson || []).find((c: any) => c.type === "HEADER");
                        const bodyComp = (componentsJson || []).find((c: any) => c.type === "BODY");

                        const requiredVars = tmpl.total_variables || counts.total;

                        let mappedVarsCount = Object.values(mappings[tmpl.id] || {}).filter(Boolean).length;
                        let isComplete = tmpl.is_mapped === 1 || requiredVars === 0 || (requiredVars > 0 && mappedVarsCount === requiredVars);

                        if (isSystem && !mappings[tmpl.id]) {
                          isComplete = true; // System templates have hardcoded mappings
                        }

                        const liveTmpl = waTemplates.find((wt: any) => wt.name.toLowerCase() === tmpl.name.toLowerCase());
                        const liveStatus = isSystem ? "SYSTEM (ACTIVE)" : (liveTmpl ? liveTmpl.status : (waTemplates.length > 0 ? "NOT FOUND" : "NOT SYNCED"));

                        // For Unofficial custom templates, make the status simply "APPROVED"
                        const displayStatus = tmpl.category === "UNOFFICIAL_CUSTOM" ? "APPROVED" : liveStatus;

                        return (
                          <tr key={tmpl.id} className="border-b border-slate-100 hover:bg-slate-50 transition-colors">
                            <td className="px-3 py-2 align-top">
                              <div className="flex items-start gap-2">
                                <div className="mt-0.5">
                                  {isComplete ? (
                                    <CheckCircle size={14} className="text-green-500" />
                                  ) : (
                                    <AlertCircle size={14} className="text-amber-500" />
                                  )}
                                </div>

                                <div>
                                  <div className="flex items-center gap-1 mb-1">
                                    <span className={`text-[10px] px-1 py-0.5 rounded font-black tracking-tighter uppercase ${isSystem ? 'bg-slate-800 text-white' : 'bg-blue-600 text-white'}`}>
                                      {isSystem ? 'SYSTEM' : 'CLIENT'}
                                    </span>
                                    <h4 className="font-bold text-xs text-slate-800 truncate">
                                      {tmpl.name.toLowerCase().replace('u_', '')}
                                    </h4>
                                  </div>

                                  <div className="flex items-center gap-1 flex-wrap">
                                    {tmpl.language && (
                                      <span className="text-[14px] px-1.5 py-0.5 rounded font-bold tracking-wider bg-slate-100 text-slate-500 border border-slate-200">
                                        {tmpl.language.toUpperCase()}
                                      </span>
                                    )}

                                    {tmpl.category && (
                                      <span className={`text-[14px] px-1.5 py-0.5 rounded font-bold tracking-wider ${tmpl.category.includes('MARKETING') ? 'bg-purple-100 text-purple-700' :
                                        tmpl.category.includes('UTILITY') ? 'bg-blue-100 text-blue-700' :
                                          'bg-slate-100 text-slate-600'
                                        }`}>
                                        {tmpl.category === "UNOFFICIAL_CUSTOM" ? "CUSTOM" : tmpl.category}
                                      </span>
                                    )}

                                    <span className={`text-[14px] px-1.5 py-0.5 rounded font-bold tracking-wider ${displayStatus.includes('APPROVED') || displayStatus.includes('ACTIVE') ? 'bg-green-100 text-green-700' :
                                      displayStatus === 'PENDING' ? 'bg-amber-100 text-amber-700' :
                                        displayStatus === 'REJECTED' ? 'bg-red-100 text-red-700' :
                                          'bg-slate-100 text-slate-600 border border-slate-200'
                                      }`}>
                                      {displayStatus}
                                    </span>
                                  </div>
                                  <div className="text-[9px] text-slate-400 font-mono mt-0.5">ID: {tmpl.id}</div>
                                </div>

                              </div>
                            </td>
                            <td className="px-3 py-2 align-top text-[14px] text-slate-600">
                              <div className="whitespace-pre-wrap leading-tight max-w-[400px]">
                                {headerComp && headerComp.format === "TEXT" && (
                                  <div className="font-bold text-slate-800 mb-1">{headerComp.text}</div>
                                )}
                                {headerComp && headerComp.format !== "TEXT" && (
                                  <div className="font-bold text-indigo-600 mb-1 bg-indigo-50 inline-block px-1 rounded">[{headerComp.format} MEDIA]</div>
                                )}
                                {bodyComp?.text || "No body text"}
                              </div>
                            </td>
                            <td className="px-3 py-2 align-top bg-slate-50/30">
                              {requiredVars > 0 ? (
                                <div className="flex flex-col gap-1.5">
                                  {Array.from({ length: requiredVars }).map((_, i) => {
                                    const varNum = i + 1;
                                    // For system templates, pre-fill with their global mapping if available
                                    const defaultMapping = isSystem && typeof tmpl.mappings === 'string' ? JSON.parse(tmpl.mappings)[varNum] : (tmpl.mappings?.[varNum]);
                                    const currentValue = mappings[tmpl.id]?.[varNum] || defaultMapping || "";

                                    return (
                                      <div key={varNum} className="flex items-center gap-1.5 relative group">
                                        <span className="text-[14px] font-mono font-bold bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded min-w-[24px] text-center">
                                          {`{{${varNum}}}`}
                                        </span>

                                        <SearchableSelect
                                          options={variableOptions}
                                          value={currentValue}
                                          onChange={(val: string) =>
                                            handleMappingChange(
                                              tmpl.id,
                                              varNum,
                                              val,
                                              requiredVars,
                                              isSystem,
                                              tmpl
                                            )
                                          }
                                          placeholder={isSystem && !currentValue ? "Click to override..." : "Select Value..."}
                                          disabled={!hasWriteAccess}
                                        />
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <span className="text-[14px] text-slate-400 flex items-center gap-1 mt-1">
                                  <CheckCircle size={14} className="text-green-500" /> No variables
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </fieldset>
          )}

        </div>
      </div>

      {/* 🚀 CUSTOM TEMPLATE MODAL */}
      {isCustomModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-200">

            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/50">
              <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <Edit3 className="text-indigo-600" size={18} /> Create Custom Meta Template
              </h2>
              <button
                onClick={() => setIsCustomModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 hover:bg-slate-100 p-1.5 rounded-full transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-5 bg-white">

              <div>
                <label className="block text-[14px] font-semibold text-slate-700 mb-1.5">Template Name</label>
                <input
                  type="text"
                  className="w-full text-[14px] text-slate-900 border border-slate-300 rounded-lg p-2.5 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-shadow placeholder:text-slate-500" placeholder="e.g. seasonal_promo"
                  value={customTemplateName}
                  onChange={(e) => setCustomTemplateName(e.target.value)}
                />
                <p className="text-[14px] text-slate-900 mt-1.5 pl-1">* Meta requires lowercase and underscores only. Spaces will be converted automatically.</p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[14px] font-semibold text-slate-700 mb-1.5">Template Language</label>
                  <select
                    className="w-full text-[14px] border border-slate-300 rounded-lg p-2.5 outline-none focus:border-indigo-500 bg-white"
                    onChange={(e) => setCustomTemplateLang(e.target.value)}
                  >
                    <option value="en_US">English (US) - en_US</option>
                    <option value="en_GB">English (UK) - en_GB</option>
                    <option value="en">English (Standard) - en</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[14px] font-semibold text-slate-700 mb-1.5">Category</label>
                  <select
                    className="w-full text-[14px] border border-slate-300 rounded-lg p-2.5 outline-none focus:border-indigo-500 bg-white"
                    onChange={(e) => setCustomTemplateCategory(e.target.value)}
                  >
                    <option value="MARKETING">MARKETING (Promos, Offers)</option>
                    <option value="UTILITY">UTILITY (Updates, Receipts)</option>
                    <option value="AUTHENTICATION">AUTHENTICATION (OTPs)</option>
                  </select>
                </div>
              </div>

              {customTemplateCategory === "AUTHENTICATION" ? (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-[14px]">
                  <strong>Strict Meta Formatting Applied:</strong> Meta no longer allows custom text for OTP templates to prevent fraud.
                  <br /><br />
                  We will automatically configure this template using Meta's official <strong>"Copy Code"</strong> format. This automatically includes your verification code, a 10-minute expiration warning, and a secure 1-tap copy button!
                </div>
              ) : (
                <>
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-4">
                    <div className="flex items-center gap-3">
                      <label className="text-[14px] font-semibold text-slate-700 whitespace-nowrap">Header (Optional)</label>
                      <div className="h-px bg-slate-200 flex-1"></div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1.5">Header Type</label>
                      <select
                        className="w-full text-[14px] border border-slate-300 rounded-lg p-2.5 outline-none focus:border-indigo-500 bg-white"
                        value={customTemplateHeaderType}
                        onChange={(e) => {
                          setCustomTemplateHeaderType(e.target.value);
                          if (e.target.value === "NONE") {
                            setCustomTemplateHeaderText("");
                            setSelectedFile(null);
                          }
                        }}
                      >
                        <option value="NONE">None</option>
                        <option value="TEXT">Text</option>
                        <optgroup label="Media Headers">
                          <option value="IMAGE">Image</option>
                          <option value="VIDEO">Video</option>
                          <option value="DOCUMENT">Document</option>
                          <option value="LOCATION">Location</option>
                        </optgroup>
                      </select>
                    </div>

                    {customTemplateHeaderType === "TEXT" && (
                      <div className="animate-in slide-in-from-top-2 duration-200">
                        <label className="block text-xs font-semibold text-slate-600 mb-1.5">Header Text</label>
                        <input
                          type="text"
                          className="w-full text-[14px] text-slate-900 border border-slate-300 rounded-lg p-2.5 outline-none focus:border-indigo-500 placeholder:text-slate-500" placeholder="e.g. Special Offer!"
                          maxLength={60}
                          value={customTemplateHeaderText}
                          onChange={(e) => setCustomTemplateHeaderText(e.target.value)}
                        />
                        <p className="text-[14px] text-slate-900 mt-1 pl-1">Max 60 characters. Variables like {'{{1}}'} are supported.</p>
                      </div>
                    )}

                    {["IMAGE", "VIDEO", "DOCUMENT"].includes(customTemplateHeaderType) && (
                      <div className="animate-in slide-in-from-top-2 duration-200">
                        <label className="block text-xs font-semibold text-slate-600 mb-1.5">Upload Media File</label>
                        <div className="relative">
                          <input
                            type="file"
                            accept={customTemplateHeaderType === 'IMAGE' ? 'image/jpeg,image/png' : customTemplateHeaderType === 'VIDEO' ? 'video/mp4' : 'application/pdf'}
                            onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                            className="w-full text-[14px] border border-slate-300 rounded-lg outline-none focus:border-indigo-500 file:mr-4 file:py-2.5 file:px-4 file:border-0 file:text-xs file:font-bold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 transition-colors cursor-pointer bg-white"
                          />
                        </div>
                        <p className="text-[14px] text-slate-400 mt-1.5 flex items-center gap-1">
                          <UploadCloud size={12} className="text-slate-400" />
                          File will be uploaded natively and securely to Meta.
                        </p>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-[14px] font-semibold text-slate-700 mb-1.5">Body Text</label>
                    <textarea
                      className="w-full min-h-[140px] text-[14px] text-slate-900 border border-slate-300 rounded-lg p-3 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 resize-none transition-shadow placeholder:text-slate-500" placeholder="Enter the text for your message here. Use {{1}}, {{2}} for dynamic variables..."
                      value={customTemplateBody}
                      onChange={(e) => setCustomTemplateBody(e.target.value)}
                    ></textarea>
                  </div>
                </>
              )}

            </div>

            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setIsCustomModalOpen(false)}
                className="px-5 py-2.5 text-[14px] font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-200 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateCustomTemplate}
                disabled={
                  isCreatingCustom ||
                  isUploadingFile ||
                  !customTemplateName ||
                  (customTemplateCategory !== "AUTHENTICATION" && !customTemplateBody) ||
                  (customTemplateCategory !== "AUTHENTICATION" && ["IMAGE", "VIDEO", "DOCUMENT"].includes(customTemplateHeaderType || "NONE") && !selectedFile)
                }
                className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-[14px] font-bold rounded-lg flex items-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
              >
                {isUploadingFile || isCreatingCustom ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                {isUploadingFile ? "Uploading File to Meta..." : isCreatingCustom ? "Creating Template..." : "Submit to Meta"}
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Branch Identity Edit Modal */}
      {editingBranch && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4" onClick={() => setEditingBranch(null)}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 className="font-bold text-slate-800 flex items-center gap-2">
                <Edit3 size={16} /> Edit Branch Identity
              </h3>
              <button onClick={() => setEditingBranch(null)} className="text-slate-400 hover:bg-slate-200 p-1.5 rounded">
                <X size={16} />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-[12px] text-slate-500">
                These override the master client values in customer messages from <strong>Branch ID {editingBranch.branch_id}</strong>. Leave blank to use the master.
              </p>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">Branch Business Name</label>
                <input
                  type="text"
                  value={editBranchName}
                  onChange={e => setEditBranchName(e.target.value)}
                  placeholder="Leave blank to use master client name"
                  className="w-full text-[13px] border border-slate-300 rounded p-2 outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">Branch Phone Number</label>
                <input
                  type="text"
                  value={editBranchPhone}
                  onChange={e => setEditBranchPhone(e.target.value)}
                  placeholder="+919876543210 (leave blank to use master)"
                  className="w-full text-[13px] border border-slate-300 rounded p-2 outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <button
                onClick={() => setEditingBranch(null)}
                className="px-4 py-2 text-[12px] font-bold text-slate-600 hover:bg-slate-200 rounded"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  if (!editingBranch) return;
                  setSavingBranchEdit(true);
                  const res = await updateBranchInfo(editingBranch.id, {
                    business_name: editBranchName.trim() || null,
                    business_phone: editBranchPhone.trim() || null,
                  });
                  if (res.success) {
                    toast.success("Branch identity updated.");
                    setEditingBranch(null);
                    await fetchPersistentConfig();
                  } else {
                    toast.error(res.error || "Failed to update branch.");
                  }
                  setSavingBranchEdit(false);
                }}
                disabled={savingBranchEdit}
                className="px-4 py-2 text-[12px] font-bold text-white bg-blue-600 hover:bg-blue-700 rounded flex items-center gap-2 disabled:opacity-50"
              >
                {savingBranchEdit ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                Save
              </button>
            </div>
          </div>
        </div>
      )}

    </main>
  );
}

// --- SUB COMPONENTS ---
function UnofficialWhatsAppSettings({
  clientId,
  initialStatus,
  initialNumber
}: {
  clientId: string | number,
  initialStatus?: "UNLINKED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "ERROR",
  initialNumber?: string
}) {
  const [waStatus, setWaStatus] = useState<"UNLINKED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "ERROR">(initialStatus || "UNLINKED");
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [connectedNumber, setConnectedNumber] = useState<string | null>(initialNumber || null);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  // Reach-out timelock (463) status for this number.
  const [timelock, setTimelock] = useState<{ locked: boolean; until: string | null }>({ locked: false, until: null });
  // Per-client send pacing (seconds between U-WA messages).
  const [delay, setDelay] = useState<number>(120);
  const [savingDelay, setSavingDelay] = useState(false);
  // Stackpost (wapptwo) provider — QR-less connect via Instance ID + Access Token.
  const [spOpen, setSpOpen] = useState(false);
  const [spInstance, setSpInstance] = useState("");
  const [spToken, setSpToken] = useState("");
  const [spConnected, setSpConnected] = useState(false); // "using stackpost" (creds saved)
  const [spSaving, setSpSaving] = useState(false);
  const [spLoggedIn, setSpLoggedIn] = useState(false);   // instance actually logged in on the gateway
  const [spQr, setSpQr] = useState<string | null>(null);
  const [spConsent, setSpConsent] = useState(false);     // ban-risk consent required before using stackpost
  const [spLocked, setSpLocked] = useState(false);       // fields read-only when prefilled from saved keys
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    getUnofficialTimelock(clientId).then(setTimelock).catch(() => {});
    getUnofficialDelay(clientId).then((d) => { if (typeof d === "number") setDelay(d); }).catch(() => {});
    getStackpostInfo(clientId).then((r: any) => {
      if (r?.success) {
        setSpConnected(!!r.connected);
        setSpInstance(r.instanceId || "");
        setSpToken(r.accessToken || "");
        setSpLocked(!!r.instanceId);
        if (r.connected || r.instanceId) setSpOpen(true);
      }
    }).catch(() => {});
  }, [clientId]);

  const handleSaveDelay = async () => {
    setSavingDelay(true);
    const r = await setUnofficialDelay(clientId, delay);
    setSavingDelay(false);
    if (r?.success && typeof r.seconds === "number") { setDelay(r.seconds); toast.success(`Send pacing set to ${r.seconds}s between messages.`); }
    else toast.error((r as any)?.error || "Failed to save delay");
  };

  const handleSaveStackpost = async () => {
    if (!spInstance.trim() || !spToken.trim()) { toast.error("Enter both Instance ID and Access Token."); return; }
    setSpSaving(true);
    try {
      const r: any = await saveStackpostCreds(clientId, spInstance.trim(), spToken.trim());
      if (r?.success) { setSpConnected(true); toast.success(r.message || "Connected via Stackpost!"); }
      else toast.error(r?.error || "Failed to connect via Stackpost.");
    } finally { setSpSaving(false); }
  };

  const handleDisconnectStackpost = async () => {
    if (!confirm("Disconnect Stackpost? Your Instance ID & Access Token stay saved so you can reconnect in one click.")) return;
    try {
      await disconnectStackpost(clientId);
      // keep spInstance / spToken prefilled so reconnecting needs no re-typing
      setSpConnected(false); setSpLoggedIn(false); setSpQr(null); setSpOpen(true);
      toast.success("Disconnected — keys kept. Click Connect to reconnect.");
    } catch { toast.error("Failed to disconnect Stackpost."); }
  };

  // Poll the real gateway state while using Stackpost; show a QR when logged out.
  useEffect(() => {
    if (!spConnected) { setSpLoggedIn(false); setSpQr(null); return; }
    let alive = true;
    const poll = async () => {
      try {
        const r: any = await getStackpostStatus(clientId);
        if (!alive || !r?.success) return;
        setSpLoggedIn(!!r.connected);
        setSpQr(r.connected ? null : (r.qr || null));
      } catch {}
    };
    poll();
    const iv = setInterval(poll, 6000);
    return () => { alive = false; clearInterval(iv); };
  }, [spConnected, clientId]);

  const fetchEngineStatus = async () => {
    const res = await fetch(`/api/wa-engine/status?tenantId=${clientId}`, {
      cache: "no-store",
    });
    if (!res.ok) return { status: "UNLINKED", qr: null };
    return res.json();
  };

  useEffect(() => {
    isMounted.current = true;
    let cancelled = false;

    async function checkLiveStatus() {
      try {
        const data = await fetchEngineStatus();
        if (cancelled) return;
        setWaStatus(data.status);
        if (data.number) setConnectedNumber(data.number);
        if (data.qr) setQrCodeUrl(data.qr);

        if (data.status === "QR_READY" || data.status === "INITIALIZING") {
          startPolling();
        }
      } catch {
        if (!cancelled) setWaStatus("UNLINKED");
      }
    }

    checkLiveStatus();

    return () => {
      cancelled = true;
      isMounted.current = false;
      stopPolling();
    };
  }, [clientId]);

  const stopPolling = () => {
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
  };

  const startPolling = () => {
    stopPolling();
    pollingRef.current = setInterval(async () => {
      try {
        const data = await fetchEngineStatus();
        console.log("[WA Poll]", data.status, data.qr ? "(QR present)" : "(no QR)");

        if (!isMounted.current) return;

        setWaStatus(data.status);
        if (data.qr) setQrCodeUrl(data.qr);
        if (data.number) setConnectedNumber(data.number);

        if (data.status === "CONNECTED" || data.status === "UNLINKED" || data.status === "ERROR") {
          stopPolling();
        }
      } catch {
        console.warn("[WA Polling] Engine unreachable, retrying...");
      }
    }, 2000);
  };

  const handleStartLinking = async () => {
    setWaStatus("INITIALIZING");
    setQrCodeUrl(null);
    setConnectedNumber(null);

    try {
      const result = await startWhatsAppEngine(clientId);
      console.log("Engine start result:", result);
      if (result && result.error) throw new Error(result.error);

      startPolling();
    } catch (error: any) {
      toast.error(error.message || "Failed to start WhatsApp Engine");
      setWaStatus("UNLINKED");
    }
  };

  const handleForceReset = async () => {
    if (!confirm("This will clear the corrupted session from the server. Continue?")) return;
    stopPolling();
    setWaStatus("INITIALIZING");
    try {
      await disconnectWhatsAppEngine(clientId);
      setWaStatus("UNLINKED");
      setQrCodeUrl(null);
      toast.success("Ghost session cleared! You can now generate a new QR code.");
    } catch {
      toast.error("Failed to reset the engine.");
      setWaStatus("ERROR");
    }
  };

  const handleDisconnect = async () => {
    if (!confirm("Are you sure you want to disconnect this device? Automations will stop sending.")) return;
    setIsDisconnecting(true);
    stopPolling();
    try {
      await disconnectWhatsAppEngine(clientId);
      setWaStatus("UNLINKED");
      setQrCodeUrl(null);
      setConnectedNumber(null);
      toast.success("WhatsApp disconnected successfully.");
    } catch {
      toast.error("Failed to disconnect from engine.");
      try {
        const data = await fetchEngineStatus();
        setWaStatus(data.status);
      } catch { }
    } finally {
      setIsDisconnecting(false);
    }
  };

  const handleCancel = () => {
    stopPolling();
    setWaStatus("UNLINKED");
    setQrCodeUrl(null);
  };

  return (
    <div className="p-6 bg-white rounded-lg border border-slate-200 shadow-sm mt-2 animate-in fade-in">
      <h3 className="text-lg font-bold mb-2 text-slate-800 flex items-center gap-2">
        <QrCode className="text-blue-500" /> Unofficial WhatsApp Setup
      </h3>
      <p className="text-sm text-slate-500 mb-4">
        Link your personal or business phone to send automated messages without Meta's official API.
      </p>

      {/* Send pacing — space out this client's unofficial messages to avoid bans/463 */}
      <div className="mb-5">
        <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide mb-1.5">Send Pacing (anti-ban)</div>
        <div className="flex items-center gap-2 flex-wrap">
          <input
            type="number"
            min={0}
            max={3600}
            value={delay}
            onChange={(e) => setDelay(Math.max(0, Math.min(3600, Number(e.target.value) || 0)))}
            className="w-24 border border-slate-300 rounded-md px-3 py-1.5 text-sm outline-none focus:border-blue-500"
          />
          <span className="text-sm text-slate-600">seconds between each message</span>
          <button
            type="button"
            onClick={handleSaveDelay}
            disabled={savingDelay}
            className="ml-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-3 py-1.5 rounded-md disabled:opacity-50"
          >
            {savingDelay ? "Saving…" : "Save"}
          </button>
        </div>
        <div className="text-[11px] text-slate-400 mt-1.5">
          Messages to this client are queued and sent one at a time, this many seconds apart (default 120). Set 0 to send immediately.
        </div>
      </div>

      {/* 🟦 STACKPOST (API) PROVIDER — QR-less connect via Instance ID + Access Token */}
      <div className="mb-5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="text-[13px] font-semibold text-slate-700 flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${spConnected ? "bg-green-500" : "bg-slate-400"}`}></span>
            Stackpost API {spConnected ? (spLoggedIn ? "· Connected" : "· Scan QR to log in") : "· connect with your Instance ID + Access Token"}
          </div>
          <button type="button" onClick={() => setSpOpen((v) => !v)} className="text-[12px] text-blue-600 hover:underline font-semibold">
            {spOpen ? "Hide" : (spConnected ? "Manage" : "Use Stackpost instead")}
          </button>
        </div>
        {spOpen && (
          <div className="mt-3 grid gap-2 max-w-md">
            {spConnected ? (
              spLoggedIn ? (
                <div className="flex items-center justify-between bg-green-50 border border-green-200 rounded-lg px-3 py-2">
                  <div className="text-[12px] text-green-700">Connected via Stackpost — instance <b>{spInstance}</b></div>
                  <button type="button" onClick={handleDisconnectStackpost} className="text-[12px] text-red-600 hover:text-red-700 font-bold">Disconnect</button>
                </div>
              ) : (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex flex-col items-center">
                  <p className="text-[12px] text-amber-700 mb-2 font-semibold text-center">
                    Stackpost instance <b>{spInstance}</b> is logged out — scan to reconnect (same instance &amp; token):
                  </p>
                  {spQr ? (
                    <img src={spQr.startsWith("data:") ? spQr : `data:image/png;base64,${spQr}`} alt="Stackpost QR" className="w-52 h-52 bg-white p-2 rounded-lg border" />
                  ) : (
                    <div className="w-52 h-52 flex items-center justify-center text-slate-400 text-[12px] border border-dashed border-slate-300 rounded-lg">Generating QR…</div>
                  )}
                  <button type="button" onClick={handleDisconnectStackpost} className="mt-3 text-[12px] text-red-600 hover:text-red-700 font-bold">Disconnect / change keys</button>
                </div>
              )
            ) : (
              <>
                <label className="flex items-start gap-2 cursor-pointer select-none">
                  <input type="checkbox" checked={spConsent} onChange={(e) => setSpConsent(e.target.checked)} className="mt-0.5 w-3.5 h-3.5 accent-blue-600 cursor-pointer shrink-0" />
                  <span className="text-[11px] text-amber-700 leading-relaxed">
                    Stackpost is an <b>unofficial</b> WhatsApp method. Easy Software is not responsible for any account ban, block, or suspension — used entirely <b>at your own risk</b>.
                  </span>
                </label>
                {spConsent ? (
                  <>
                    {spLocked && (
                      <div className="text-[11px] text-emerald-600">✓ Saved keys loaded (read-only). <button type="button" onClick={() => { setSpLocked(false); setSpInstance(""); setSpToken(""); }} className="text-blue-600 underline font-semibold">Change keys</button></div>
                    )}
                    <input value={spInstance} onChange={(e) => setSpInstance(e.target.value)} readOnly={spLocked} placeholder="Instance ID (e.g. 6685640DD324)" className={`border border-slate-300 rounded-md px-3 py-1.5 text-sm outline-none focus:border-blue-500 ${spLocked ? "bg-slate-100 text-slate-500" : ""}`} />
                    <input value={spToken} onChange={(e) => setSpToken(e.target.value)} readOnly={spLocked} placeholder="Access Token (e.g. 9250yKPgQz)" className={`border border-slate-300 rounded-md px-3 py-1.5 text-sm outline-none focus:border-blue-500 ${spLocked ? "bg-slate-100 text-slate-500" : ""}`} />
                    <button type="button" onClick={handleSaveStackpost} disabled={spSaving} className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold px-4 py-1.5 rounded-md disabled:opacity-50 w-fit">
                      {spSaving ? "Verifying…" : "Connect via Stackpost"}
                    </button>
                    <p className="text-[11px] text-slate-400">Paste the Instance ID &amp; Access Token from the Stackpost dashboard. If that instance isn't logged in, a <b>QR to scan appears here right after you connect</b>.</p>
                  </>
                ) : (
                  <p className="text-[11px] text-slate-400">Check the box above to accept the disclaimer, then enter your Stackpost keys.</p>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Reach-out timelock (463) warning — this number is currently restricted */}
      {timelock.locked && (
        <div className="mb-5 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3">
          <div className="flex items-start gap-2">
            <AlertTriangle size={18} className="text-rose-600 shrink-0 mt-0.5" />
            <div className="text-[13px] text-rose-800 leading-relaxed">
              <strong>Reach-out timelocked (error 463).</strong> WhatsApp has restricted outbound messages from this number
              {timelock.until ? <> until <strong>{new Date(timelock.until).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true })}</strong></> : ""}.
              <div className="mt-1 text-rose-700">
                Stop sending on this number and let it rest — continuing to send <em>extends</em> the lock. Only message contacts you have 2-way history with.
              </div>
            </div>
          </div>
        </div>
      )}

      {!spConnected && (waStatus === "UNLINKED" || waStatus === "ERROR") && (
        <button
          type="button"
          onClick={handleStartLinking}
          className="settings-btn-primary w-full bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded font-medium flex justify-center items-center gap-2"
        >
          <QrCode size={16} /> Generate QR Code to Link
        </button>
      )}

      {(waStatus === "ERROR" || waStatus === "INITIALIZING") && (
        <button
          type="button"
          onClick={handleForceReset}
          className="w-full mt-3 bg-red-100 hover:bg-red-200 text-red-600 border border-red-200 py-2.5 rounded font-bold flex justify-center items-center transition-colors text-sm"
        >
          Force Reset Stuck Session
        </button>
      )}

      {waStatus === "INITIALIZING" && (
        <div className="flex flex-col items-center justify-center p-6 text-slate-600 border border-slate-100 bg-slate-50 rounded-lg mt-4">
          <Loader2 className="h-8 w-8 animate-spin mb-4 text-blue-500" />
          <p className="font-medium text-[14px]">Waking up WhatsApp Engine...</p>
          <p className="text-[11px] mt-2 text-slate-400">This usually takes 5–10 seconds.</p>
          <button
            type="button"
            className="text-sm text-slate-400 hover:text-slate-700 mt-4 underline"
            onClick={handleCancel}
          >
            Cancel
          </button>
        </div>
      )}

      {waStatus === "QR_READY" && qrCodeUrl && (
        <div className="flex flex-col items-center justify-center border border-slate-100 bg-slate-50 p-6 rounded-lg mt-4">
          <p className="mb-4 font-medium text-blue-600 animate-pulse text-[14px]">
            Open WhatsApp on your phone and scan this code:
          </p>
          <div className="border-4 border-white shadow-sm rounded-xl overflow-hidden p-2 bg-white">
            <img
              src={
                qrCodeUrl.startsWith('data:')
                  ? qrCodeUrl
                  : qrCodeUrl.startsWith('http')
                    ? qrCodeUrl
                    : `data:image/png;base64,${qrCodeUrl}`
              }
              alt="WhatsApp QR Code"
              className="w-64 h-64"
              onError={(e) => console.error("QR image failed to load")}
              onLoad={() => console.log("QR image loaded successfully")}
            />
          </div>
          <button
            type="button"
            className="text-sm text-slate-500 hover:text-slate-800 mt-6"
            onClick={handleCancel}
          >
            Cancel Process
          </button>
        </div>
      )}

      {waStatus === "CONNECTED" && (
        <div className="flex flex-col items-center justify-center bg-green-50 p-6 rounded-lg border border-green-200 mt-4">
          <CheckCircle className="h-10 w-10 text-green-500 mb-2" />
          <h4 className="font-bold text-green-800">Successfully Connected!</h4>
          <p className="text-sm text-green-600 mt-1">
            Linked Number:{" "}
            <span className="font-mono bg-white px-2 py-1 rounded border border-green-100">
              {connectedNumber}
            </span>
          </p>
          <button
            type="button"
            disabled={isDisconnecting}
            className="settings-btn-primary bg-red-500 hover:bg-red-600 text-white w-full mt-6 py-2 flex justify-center items-center gap-2 disabled:opacity-50"
            onClick={handleDisconnect}
          >
            {isDisconnecting ? <Loader2 size={14} className="animate-spin" /> : <PhoneOff size={14} />}
            {isDisconnecting ? "Disconnecting..." : "Disconnect Device"}
          </button>
        </div>
      )}
    </div>
  );
}

function SearchableSelect({
  options,
  value,
  onChange,
  placeholder,
  disabled
}: {
  options: any[];
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const [dropdownPos, setDropdownPos] = useState({ top: 0, left: 0, width: 0 });

  const calculatePosition = () => {
    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setDropdownPos({
        top: rect.bottom + window.scrollY,
        left: rect.left + window.scrollX,
        width: rect.width
      });
    }
  };

  useEffect(() => {
    if (isOpen) {
      calculatePosition();
      window.addEventListener('scroll', calculatePosition, true);
      window.addEventListener('resize', calculatePosition);
    }
    return () => {
      window.removeEventListener('scroll', calculatePosition, true);
      window.removeEventListener('resize', calculatePosition);
    };
  }, [isOpen]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const allOptions = options.flatMap((g: any) => g.options);
  const selectedLabel = allOptions.find((o: any) => o.value === value)?.label || value;

  const filteredGroups = options.map((group: any) => ({
    ...group,
    options: group.options.filter((opt: any) =>
      opt.label.toLowerCase().includes(search.toLowerCase()) ||
      opt.value.toLowerCase().includes(search.toLowerCase())
    )
  })).filter((g: any) => g.options.length > 0);

  return (
    <div className="relative w-full" ref={containerRef}>
      <div
        className={`text-[14px] py-1 px-2 border border-slate-300 rounded w-full bg-white text-slate-700 flex justify-between items-center transition-colors ${disabled ? 'opacity-60 cursor-not-allowed bg-slate-50' : 'cursor-pointer hover:border-blue-400'}`}
        onClick={() => {
          if (disabled) return;
          setIsOpen(!isOpen);
        }}
      >
        <span className="truncate flex-1">{value ? selectedLabel : <span className="text-slate-400">{placeholder}</span>}</span>
        <ChevronDown size={10} className="text-slate-400 ml-1" />
      </div>

      {isOpen && (
        <div
          className="fixed z-[9999] mt-1 bg-white border border-slate-200 rounded-md shadow-2xl max-h-60 flex flex-col text-[14px]"
          style={{
            top: dropdownPos.top - window.scrollY,
            left: dropdownPos.left,
            width: Math.max(dropdownPos.width, 220)
          }}
        >
          <div className="p-2 border-b border-slate-100 sticky top-0 bg-white rounded-t-md">
            <div className="flex items-center bg-slate-50 border border-slate-200 rounded px-2">
              <Search size={10} className="text-slate-400 mr-1" />
              <input
                autoFocus
                className="bg-transparent w-full py-1.5 outline-none text-slate-700 placeholder:text-slate-400"
                placeholder="Search..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="overflow-y-auto flex-1 p-1">
            {filteredGroups.map((group: any) => (
              <div key={group.label} className="mb-1">
                <div className="px-2 py-1 text-[9px] font-bold text-slate-400 uppercase">{group.label}</div>
                {group.options.map((opt: any) => (
                  <div
                    key={`${opt.value}-${opt.label}`}
                    className={`px-2 py-1.5 rounded cursor-pointer flex items-center justify-between ${value === opt.value ? 'bg-blue-50 text-blue-600' : 'hover:bg-slate-50 text-slate-700'}`}
                    onClick={() => {
                      onChange(opt.value);
                      setIsOpen(false);
                      setSearch("");
                    }}
                  >
                    <span>{opt.label}</span>
                    {value === opt.value && <Check size={10} />}
                  </div>
                ))}
              </div>
            ))}
            {filteredGroups.length === 0 && search && <div className="p-2 text-center text-slate-400">No variables found</div>}
          </div>

          <div className="p-2 border-t border-slate-100 bg-slate-50 rounded-b-md">
            <p className="text-[9px] text-slate-400 mb-1 flex items-center gap-1"><Type size={9} /> Custom Text:</p>
            <div className="flex gap-1">
              <input
                className="flex-1 border border-slate-300 rounded px-2 py-1 text-[14px] outline-none focus:border-blue-500"
                placeholder="Type & Enter..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && search) {
                    onChange(search);
                    setIsOpen(false);
                  }
                }}
              />
              <button
                type="button"
                className="bg-blue-600 text-white rounded px-2 hover:bg-blue-700"
                onClick={() => {
                  if (search) {
                    onChange(search);
                    setIsOpen(false);
                  }
                }}
              >
                <Check size={10} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function InputGroup({ label, placeholder, name, type = "text", defaultValue, autoComplete = "on", onBlur, onChange }: any) {
  return (
    <div className="settings-input-wrapper mb-3">
      <label className="settings-input-label block text-xs font-bold text-slate-600 mb-1">{label}</label>
      <input
        name={name}
        type={type}
        autoComplete={autoComplete}
        key={defaultValue}
        defaultValue={defaultValue}
        placeholder={placeholder}
        onBlur={onBlur}
        onChange={onChange}
        className="settings-input-field w-full text-[14px] text-slate-900 border border-slate-300 rounded p-2 outline-none focus:border-blue-500 transition-colors" />
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="settings-empty-state flex flex-col items-center justify-center p-10 text-slate-400">
      <AlertCircle size={32} className="mb-2 opacity-50" />
      <p className="text-[14px] font-medium">{text}</p>
    </div>
  );
}

function LoadingState({ text }: { text: string }) {
  return (
    <div className="settings-loading-state flex flex-col items-center justify-center p-10 text-blue-500">
      <Loader2 size={32} className="animate-spin mb-2" />
      <p className="text-[14px] font-bold">{text}</p>
    </div>
  );
}