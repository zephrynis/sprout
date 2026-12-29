{{/* Chart name, optionally overridden. */}}
{{- define "sprout.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Base name for every resource. The release name alone when it already contains
the chart name, so `helm install sprout ...` does not produce "sprout-sprout".
Kept short enough that the longest suffix (-postgresql) still fits in 63 characters.
*/}}
{{- define "sprout.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 50 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 50 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 50 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/* Labels put on every resource. */}}
{{- define "sprout.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "sprout.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Labels that identify one component's pods. Used in selectors, so they must never change.
Call with (dict "root" . "component" "api").
*/}}
{{- define "sprout.selectorLabels" -}}
app.kubernetes.io/name: {{ include "sprout.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/* Image reference for a component. Call with (dict "root" . "image" .Values.api.image). */}}
{{- define "sprout.image" -}}
{{- printf "%s:%s" .image.repository (.image.tag | default .root.Values.imageTag | default .root.Chart.AppVersion) }}
{{- end }}

{{/* Name of the Secret this chart creates (database password, connection string and encryption key). */}}
{{- define "sprout.secretName" -}}
{{- include "sprout.fullname" . }}
{{- end }}

{{/* Name and key of the Secret holding the API's DATABASE_URL. */}}
{{- define "sprout.databaseUrlSecretName" -}}
{{- if and (not .Values.postgresql.enabled) .Values.externalDatabase.existingSecret }}
{{- .Values.externalDatabase.existingSecret }}
{{- else }}
{{- include "sprout.secretName" . }}
{{- end }}
{{- end }}

{{- define "sprout.databaseUrlSecretKey" -}}
{{- if and (not .Values.postgresql.enabled) .Values.externalDatabase.existingSecret }}
{{- .Values.externalDatabase.existingSecretKey }}
{{- else -}}
database-url
{{- end }}
{{- end }}

{{/*
Password for the bundled PostgreSQL: the value from values.yaml if set, otherwise
the one already stored in the cluster, otherwise a new random one. Reusing the
stored one matters: the database only reads the password when it is first created.
*/}}
{{- define "sprout.postgresqlPassword" -}}
{{- if .Values.postgresql.auth.password }}
{{- .Values.postgresql.auth.password }}
{{- else }}
{{- $existing := lookup "v1" "Secret" .Release.Namespace (include "sprout.secretName" .) }}
{{- if and $existing $existing.data (index $existing.data "postgres-password") }}
{{- index $existing.data "postgres-password" | b64dec }}
{{- else }}
{{- randAlphaNum 32 }}
{{- end }}
{{- end }}
{{- end }}

{{/* Settings shared by every pod. */}}
{{- define "sprout.podDefaults" -}}
automountServiceAccountToken: false
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/* Container hardening shared by every container; none of them need to write to their image. */}}
{{- define "sprout.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: [ALL]
seccompProfile:
  type: RuntimeDefault
{{- end }}

{{/*
The address people reach Sprout at, used in the links the API gives to apps that sign in
through OAuth. Taken from `publicUrl`, or else from the ingress host.
*/}}
{{- define "sprout.publicUrl" -}}
{{- if .Values.publicUrl -}}
{{- .Values.publicUrl -}}
{{- else if .Values.ingress.enabled -}}
{{- printf "%s://%s" (ternary "https" "http" (gt (len .Values.ingress.tls) 0)) .Values.ingress.host -}}
{{- end -}}
{{- end }}

{{/* Name of the runner and all that belongs to it. */}}
{{- define "sprout.runnerName" -}}
{{- include "sprout.fullname" . }}-runner
{{- end }}

{{/* Where the runner and the pods of agents live, apart from the rest. */}}
{{- define "sprout.agentsNamespace" -}}
{{- $namespace := .Values.agents.namespace.name | default (printf "%s-agents" (.Release.Namespace | trunc 56 | trimSuffix "-")) }}
{{- if eq $namespace .Release.Namespace }}
{{- fail "agents.namespace.name must not be the release's own namespace: the runner could then read Sprout's secrets." }}
{{- end }}
{{- $namespace }}
{{- end }}

{{/* What the API and the runner share: the one already in the cluster, otherwise a new random one. */}}
{{- define "sprout.runnerSecret" -}}
{{- $existing := lookup "v1" "Secret" .Release.Namespace (include "sprout.runnerName" .) }}
{{- if and $existing $existing.data (index $existing.data "runner-secret") }}
{{- index $existing.data "runner-secret" | b64dec }}
{{- else }}
{{- randAlphaNum 48 }}
{{- end }}
{{- end }}

{{/* What apps/runner/src/kubernetes/index.ts reads. */}}
{{- define "sprout.runnerSettings" -}}
{{- $agents := .Values.agents }}
{{- if not $agents.claudeImage }}
{{- fail "agents.claudeImage is empty. Sprout does not publish an image with Claude Code: build it as the chart README describes." }}
{{- end }}
{{- dict
  "gatewayImage" (include "sprout.image" (dict "root" . "image" $agents.gateway.image))
  "gitImage" (include "sprout.image" (dict "root" . "image" $agents.gitImage))
  "toolsImage" (include "sprout.image" (dict "root" . "image" $agents.toolsImage))
  "claudeImage" $agents.claudeImage
  "codexImage" ($agents.codexImage | default "")
  "allowUnrestrictedNetwork" $agents.network.allowUnrestrictedNetwork
  "allowSharedProcessLimit" $agents.pods.allowSharedProcessLimit
  "control" (include "sprout.selectorLabels" (dict "root" . "component" "network-control") | fromYaml)
  "storage" (dict "className" $agents.storage.className "work" $agents.storage.work "clean" $agents.storage.clean "account" $agents.storage.account)
  "limits" $agents.limits
  "resources" $agents.resources
  "openInternet" (ne (toString $agents.network.openInternet) "false")
  "toolsHosts" $agents.network.toolsHosts
  "privateHosts" $agents.network.privateHosts
  "blockedAddresses" ($agents.network.blockedAddresses | default list)
  "pods" (dict
    "imagePullPolicy" $agents.pods.imagePullPolicy
    "imagePullSecrets" (.Values.imagePullSecrets | default list)
    "runtimeClassName" $agents.pods.runtimeClassName
    "nodeSelector" $agents.pods.nodeSelector
    "tolerations" $agents.pods.tolerations)
  | toJson }}
{{- end }}
