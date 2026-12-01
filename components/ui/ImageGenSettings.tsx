"use client";

import { useState } from "react";
import { CUSTOM_IMAGE_MODEL_HINTS, findImageModelOption, IMAGE_PROVIDERS, isKnownNonImageChatProvider, matchImageProviderPreset } from "@/lib/image-models";
import type { ProviderConfig } from "@/lib/provider-config";

const control = "mt-1 h-10 w-full min-w-0 rounded-lg border border-rule bg-bg px-2 text-[13px] text-ink";

export function ImageGenSettings({ value, onChange }: { value: ProviderConfig; onChange: (config: ProviderConfig) => void }) {
  const [customProvider, setCustomProvider] = useState(false);
  const [customModel, setCustomModel] = useState(false);
  const provider = matchImageProviderPreset(value.imageBaseUrl);
  const selected = customProvider ? "custom" : provider?.id ?? (value.imageBaseUrl ? "custom" : "shared");
  const sharedPreset = matchImageProviderPreset(value.baseUrl);
  const activePreset = selected === "shared" ? sharedPreset : provider;
  const groups = activePreset ? [{ label: activePreset.label, models: activePreset.models }] : IMAGE_PROVIDERS;
  const knownModel = groups.some((group) => group.models.some((m) => m.id === value.imageModel));
  const manual = customModel || Boolean(value.imageModel && !knownModel);
  const chatCannotDraw = selected === "shared" && isKnownNonImageChatProvider(value.baseUrl);
  const currentOption = value.imageModel ? findImageModelOption(value.imageModel) : undefined;

  return (
    <div id="gloss-image-gen-settings" className="mt-3 border-t border-rule pt-3">
      <p className="font-medium">图片生成 · Image generation</p>
      <p className="mt-1 text-[11px] text-ink-3">用于问答配图讲解与书库封面绘制。</p>

      {chatCannotDraw && (
        <p className="mt-2 rounded-lg border border-rule bg-sunk/70 px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-2">
          当前聊天服务商（DeepSeek）暂不提供生图接口，请在下方「生图服务商」选择 <strong>OpenAI</strong>、<strong>硅基流动</strong>、<strong>Google Gemini</strong> 或<strong>自定义兼容服务</strong>。
        </p>
      )}

      <label className="mt-3 block">
        生图服务商
        <select
          aria-label="Image provider"
          className={control}
          value={selected}
          onChange={(event) => {
            const next = IMAGE_PROVIDERS.find((p) => p.id === event.target.value);
            setCustomProvider(event.target.value === "custom");
            setCustomModel(false);
            onChange({ ...value, imageBaseUrl: next?.baseUrl ?? "", imageApiKey: "", imageModel: next?.models[0].id ?? "" });
          }}
        >
          <option value="shared">使用聊天服务 / Same as chat</option>
          {IMAGE_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          <option value="custom">自定义兼容服务 / Custom</option>
        </select>
      </label>
      {activePreset && <p className="mt-1 text-[11px] text-ink-3">{activePreset.hint}</p>}

      {selected === "custom" && (
        <label className="mt-3 block">
          Image API base URL
          <input
            aria-label="Image API base URL"
            className={control}
            value={value.imageBaseUrl}
            placeholder="https://your-provider.example/v1"
            type="url"
            required
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onChange({ ...value, imageBaseUrl: event.target.value, imageApiKey: "" })}
          />
        </label>
      )}
      {selected !== "shared" && (
        <label className="mt-3 block">
          生图 API 密钥
          <input
            aria-label="Image API key"
            className={control}
            type="password"
            autoComplete="off"
            value={value.imageApiKey}
            placeholder="所选生图服务商的 API key"
            onChange={(event) => onChange({ ...value, imageApiKey: event.target.value })}
          />
        </label>
      )}

      <label className="mt-3 block">
        图片生成模型 / Image model
        <select
          aria-label="Image model"
          className={control}
          value={manual ? "custom" : value.imageModel}
          onChange={(event) => {
            setCustomModel(event.target.value === "custom");
            onChange({ ...value, imageModel: event.target.value === "custom" ? "" : event.target.value });
          }}
        >
          <option value="">{selected === "shared" ? "不启用 / Disabled" : "请选择模型"}</option>
          {groups.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </optgroup>
          ))}
          <option value="custom">自定义模型 / Custom model</option>
        </select>
      </label>

      {currentOption && !manual && (
        <p className="mt-1.5 rounded-md bg-sunk/60 px-2.5 py-1.5 text-[11.5px] leading-snug text-ink-2">
          <span className="font-mono text-[11px] text-ink-3">{currentOption.id}</span>
          {" · "}
          {currentOption.hint}
        </p>
      )}

      {manual && (
        <div className="mt-3">
          <label className="block">
            自定义生图模型 ID
            <input
              aria-label="Custom image model ID"
              className={control}
              value={value.imageModel}
              placeholder="例如 gemini-2.5-flash-image / gemini-3.1-flash-image-preview / gpt-image-1"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onChange({ ...value, imageModel: event.target.value })}
            />
          </label>
          <div className="mt-2">
            <p className="text-[11px] text-ink-3">常用模型 ID（点击填入）：</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {CUSTOM_IMAGE_MODEL_HINTS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  title={m.hint}
                  onClick={() => onChange({ ...value, imageModel: m.id })}
                  className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
                    value.imageModel === m.id
                      ? "border-ink bg-sunk font-medium text-ink"
                      : "border-rule bg-bg text-ink-2 hover:border-rule-strong hover:text-ink"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            {currentOption && <p className="mt-1.5 text-[11px] text-ink-3">{currentOption.hint}</p>}
          </div>
        </div>
      )}

      <p className="mt-2 text-[11px] leading-relaxed text-ink-3">
        自动兼容 Google Gemini 原生 <code className="font-mono">generateContent</code> / <code className="font-mono">predict</code> 与标准 OpenAI <code className="font-mono">/images/generations</code> 接口；推荐 <strong>Gemini 2.5 / 3.1 Flash Image</strong>、<strong>GPT Image 1</strong> 或 <strong>Qwen Image</strong>。独立生图服务使用独立密钥。
      </p>
      {selected === "custom" && !value.imageBaseUrl.trim() && (
        <p role="alert" className="mt-1 text-[11px] text-rubric-text">
          请填写生图服务地址。
        </p>
      )}
    </div>
  );
}
