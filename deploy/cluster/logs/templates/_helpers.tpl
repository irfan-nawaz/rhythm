{{- define "logs.labels" -}}
app.kubernetes.io/name: logs
app.kubernetes.io/component: {{ . }}
{{- end }}

{{- define "logs.locked" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
{{- end }}
