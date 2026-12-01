"use client";

import { useState } from "react";
import { IMAGE_PROVIDERS } from "@/lib/image-models";
import type { ProviderConfig } from "@/lib/provider-config";

const control = "mt-1 h-10 w-full min-w-0 rounded-lg border border-rule bg-bg px-2 text-[13px] text-ink";

export function ImageGenSettings({ value, onChange }: { value: ProviderConfig; onChange: (config: ProviderConfig) => void }) {
  const [customProvider, setCustomProvider] = useState(false);
  const [customModel, setCustomModel] = useState(false);
  const provider = IMAGE_PROVIDERS.find((p) => p.baseUrl === value.imageBaseUrl);
  const selected = customProvider ? "custom" : provider?.id ?? (value.imageBaseUrl ? "custom" : "shared");
  const models = (selected === "shared" ? IMAGE_PROVIDERS.find((p) => p.baseUrl === value.baseUrl) : provider)?.models;
  const groups = models ? [{ label: provider?.label ?? "Models", models }] : IMAGE_PROVIDERS;
  const knownModel = groups.some((group) => group.models.some((m) => m.id === value.imageModel));
  const manual = customModel || Boolean(value.imageModel && !knownModel);

  return (
    <div className="mt-3 border-t border-rule pt-3">
      <p className="font-medium">图片生成 · Image generation</p>
      <p className="mt-1 text-[11px] text-ink-3">用于问答配图讲解与书库封面绘制。</p>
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
      {manual && (
        <label className="mt-3 block">
          自定义生图模型 ID
          <input
            aria-label="Custom image model ID"
            className={control}
            value={value.imageModel}
            placeholder="例如 gpt-image-1 / dall-e-3"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onChange({ ...value, imageModel: event.target.value })}
          />
        </label>
      )}
      <p className="mt-2 text-[11px] text-ink-3">需使用支持 OpenAI /images/generations 的服务商。独立生图服务使用独立密钥。</p>
      {selected === "custom" && !value.imageBaseUrl.trim() && (
        <p role="alert" className="mt-1 text-[11px]">
          请填写生图服务地址。
        </p>
      )}
    </div>
  );
}
