/**
 * The body Proxmox products have to be told to send: a webhook target there has
 * no default. The dashboard shows it, and the proxmox adapter reads it.
 */
export const PROXMOX_BODY_TEMPLATE = `{
  "title": "{{ escape title }}",
  "message": "{{ escape message }}",
  "severity": "{{ severity }}",
  "timestamp": {{ timestamp }},
  "fields": {{ json fields }}
}`;
