{{/*
Chart name, overridable with nameOverride.
*/}}
{{- define "cqrs-restate.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Fully qualified name: "<release>-<chart>" unless the release name already
contains the chart name, or fullnameOverride is set.
*/}}
{{- define "cqrs-restate.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := include "cqrs-restate.name" . }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "cqrs-restate.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Labels every object carries. Per-object labels add app.kubernetes.io/name and
component on top.
*/}}
{{- define "cqrs-restate.labels" -}}
app.kubernetes.io/part-of: cqrs-restate
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ include "cqrs-restate.chart" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}

{{/*
Selector labels for one object. Call with (dict "name" "<object name>" "root" $).
*/}}
{{- define "cqrs-restate.selectorLabels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
{{- end }}

{{/*
Secret CloudNativePG generates for the application role. An external database
must name its own Secret when postgres.enabled is false.
*/}}
{{- define "cqrs-restate.dbSecretName" -}}
{{- if .Values.database.connectionSecret -}}
{{- .Values.database.connectionSecret }}
{{- else if .Values.postgres.enabled -}}
{{- printf "%s-pg-app" (include "cqrs-restate.fullname" .) }}
{{- else -}}
{{- fail "postgres.enabled=false requires database.connectionSecret (a Secret with username, password, host and port)" }}
{{- end -}}
{{- end }}

{{/*
Superuser secret, used only by the db-init Job.
*/}}
{{- define "cqrs-restate.dbSuperuserSecretName" -}}
{{- printf "%s-pg-superuser" (include "cqrs-restate.fullname" .) }}
{{- end }}

{{/*
nginx configuration for the frontend, mounted over the image's
/etc/nginx/conf.d/default.conf. The image bakes a copy with the literal
cqrs-restate-* Service names, which only matches a release named
"cqrs-restate"; rendering it here keeps the proxy targets on the
release-derived names.
*/}}
{{- define "cqrs-restate.frontendNginxConf" -}}
{{- $fullname := include "cqrs-restate.fullname" . -}}
{{- $routes := list
    (dict "path" "order" "service" "order" "timeout" "30s")
    (dict "path" "customer" "service" "customer" "timeout" "30s")
    (dict "path" "warehouse" "service" "warehouse" "timeout" "30s")
    (dict "path" "invoice" "service" "invoice" "timeout" "30s")
    (dict "path" "history" "service" "order-history" "timeout" "120s") -}}
server {
    listen {{ .Values.frontend.port }};
    server_name _;

    root /usr/share/nginx/html;
    index index.html;

    location /healthz {
        access_log off;
        add_header content-type text/plain;
        return 200 'ok';
    }
{{- range $routes }}
{{- $port := (index $.Values.services .service).port }}
    # /api/{{ .path }}/ -> {{ $fullname }}-{{ .service }}-service:{{ $port }}/api/
    location /api/{{ .path }}/ {
        proxy_pass http://{{ $fullname }}-{{ .service }}-service:{{ $port }}/api/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout {{ .timeout }};
    }
{{- end }}

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
}
{{- end }}

{{/*
Image reference for a values entry with repository/tag.
*/}}
{{- define "cqrs-restate.image" -}}
{{- printf "%s:%s" .repository (.tag | toString) }}
{{- end }}

{{/*
The imagePullSecrets list for a pod spec, without the key.

Accepts a list of secret names, Helm's usual list of {name: ...} maps, or the
single-string forms --set produces:
  --set imagePullSecrets=lighthouse-registry   -> one name
  --set imagePullSecrets=[]                    -> the string "[]" -> none
(without this, "[]" is truthy and would render as a scalar, which the API
server rejects).

Renders nothing when .Values.imagePullSecrets is empty (the default), so the
pod keeps the ServiceAccount's pull secrets instead of referencing a Secret
that may not exist. Call it with the root context and guard on the rendered
string, not on the value:

  {{- with include "cqrs-restate.imagePullSecrets" $ | trim }}
  imagePullSecrets:
    {{- . | nindent 8 }}
  {{- end }}
*/}}
{{- define "cqrs-restate.imagePullSecrets" -}}
{{- $value := .Values.imagePullSecrets -}}
{{- if kindIs "string" $value -}}
{{- $value = trim $value -}}
{{- if not $value -}}
{{- $value = list -}}
{{- else if hasPrefix "[" $value -}}
{{- $value = fromJsonArray $value -}}
{{- else -}}
{{- $value = list $value -}}
{{- end -}}
{{- end -}}
{{- $secrets := list -}}
{{- range $value -}}
{{- $secrets = append $secrets (kindIs "string" . | ternary (dict "name" .) .) -}}
{{- end -}}
{{- if $secrets -}}
{{- toYaml $secrets -}}
{{- end -}}
{{- end }}
