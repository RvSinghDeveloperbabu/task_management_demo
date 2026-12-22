{{- define "task-app.backendImage" -}}
{{ if .Values.image.registry }}{{ .Values.image.registry }}/{{ end }}{{ .Values.image.backend.repository }}:{{ .Values.image.backend.tag }}
{{- end }}

{{- define "task-app.frontendImage" -}}
{{ if .Values.image.registry }}{{ .Values.image.registry }}/{{ end }}{{ .Values.image.frontend.repository }}:{{ .Values.image.frontend.tag }}
{{- end}}