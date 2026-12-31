{{/* Labels that pick out one part of Rhythm: include "rhythm.selector" "api" */}}
{{- define "rhythm.selector" -}}
app.kubernetes.io/name: rhythm
app.kubernetes.io/component: {{ . }}
{{- end }}

{{/* The web app has a namespace of its own. Whoever looks after it sees its logs and can
     restart it, and doesn't come near the backend's logs and passwords. */}}
{{- define "rhythm.webNamespace" -}}
{{ .Release.Namespace }}-web
{{- end }}

{{- define "rhythm.backendImage" -}}
{{ .Values.image.registry }}/rhythm-backend:{{ required "image.tag is empty: pass --set image.tag=<commit>, or let CI write deploy/live.yaml" .Values.image.tag }}
{{- end }}

{{- define "rhythm.webImage" -}}
{{ .Values.image.registry }}/rhythm-web:{{ required "image.tag is empty: pass --set image.tag=<commit>, or let CI write deploy/live.yaml" .Values.image.tag }}
{{- end }}

{{/* Every pod runs as a normal user and can't gain more rights. */}}
{{- define "rhythm.podSecurity" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
seccompProfile: { type: RuntimeDefault }
{{- end }}

{{- define "rhythm.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
{{- end }}

{{/* Settings for the backend processes: plain ones from values.yaml, the rest from the Secret. */}}
{{- define "rhythm.backendEnv" -}}
envFrom:
  - secretRef: { name: {{ .Values.secretName }} }
env:
  {{- range $name, $value := .Values.env }}
  - { name: {{ $name }}, value: {{ $value | quote }} }
  {{- end }}
  {{- with .Values.assistant }}
  {{- if .model }}
  - { name: ASSISTANT_MODEL, value: {{ .model | quote }} }
  - { name: ASSISTANT_FALLBACK_MODEL, value: {{ .fallback | default "" | quote }} }
  - { name: OLLAMA_URL, value: "http://{{ .ip }}:{{ .port }}" }
  {{- end }}
  {{- end }}
{{- end }}

{{/* Put the copies on different nodes when there are nodes to choose from. */}}
{{- define "rhythm.spread" -}}
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: ScheduleAnyway
    labelSelector:
      matchLabels: {{- include "rhythm.selector" . | nindent 8 }}
    matchLabelKeys: [pod-template-hash]
{{- end }}
