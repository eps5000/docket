import { createHash } from 'node:crypto';
import { expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';
import type { Page } from '@playwright/test';
import { layoutReport } from '../../docker/smoke/ui-sweep.mjs';

/** Frozen DKT-302 pilot-s3-fixture.json, stored byte for byte for every replay. */
const frozenBytes = Buffer.from(
  'ewogICJpZCI6ICJka3QtMzAyLXMzLWZyb3plbi12MSIsCiAgImJhc2Vfc2hhIjogIjNhNDg0NzQ4YWE2ZWE2YWRlMGQ4NDM5MTliNjIyMWIwNWYwYWI4MzciLAogICJzb3VyY2UiOiAiREtULTMwMiBhY2NlcHRhbmNlIHY0OyBES1QtMjkyIGFwcHJvdmVkIHBsYW4gYW5kIHByb3RvdHlwZTsgbWVyZ2VkIFMxYi9TMiByb3V0ZXMiLAogICJyYW5rZWQiOiBbCiAgICB7CiAgICAgICJpZCI6ICJES1QtMSIsCiAgICAgICJwcm9qZWN0IjogIkRLVCIsCiAgICAgICJyYW5rIjogMSwKICAgICAgInN0YXR1cyI6ICJwbGFubmluZyIsCiAgICAgICJwaGFzZSI6ICJwbGFubmluZyIsCiAgICAgICJuZXh0X293bmVyIjogInByb2R1Y2VyIiwKICAgICAgImJsb2NrZXJzIjogMCwKICAgICAgInByb2dyZXNzIjogewogICAgICAgICJkb25lIjogMCwKICAgICAgICAidG90YWwiOiAzCiAgICAgIH0sCiAgICAgICJwYXVzZWQiOiBmYWxzZQogICAgfSwKICAgIHsKICAgICAgImlkIjogIkdGLTEiLAogICAgICAicHJvamVjdCI6ICJHRiIsCiAgICAgICJyYW5rIjogMiwKICAgICAgInN0YXR1cyI6ICJyZWFkeSIsCiAgICAgICJwaGFzZSI6ICJidWlsZCIsCiAgICAgICJuZXh0X293bmVyIjogImltcGxlbWVudGVyIiwKICAgICAgImJsb2NrZXJzIjogMSwKICAgICAgInByb2dyZXNzIjogewogICAgICAgICJkb25lIjogMiwKICAgICAgICAidG90YWwiOiA2CiAgICAgIH0sCiAgICAgICJwYXVzZWQiOiBmYWxzZSwKICAgICAgImJsb2NrZXJfcHJpbWl0aXZlIjogewogICAgICAgICJmcm9tIjogIkRLVC0xIiwKICAgICAgICAibGlua190eXBlIjogImJsb2NrcyIsCiAgICAgICAgInNhdGlzZmllZF93aGVuIjogImRvbmUiLAogICAgICAgICJjbGVhcmVkIjogZmFsc2UKICAgICAgfQogICAgfSwKICAgIHsKICAgICAgImlkIjogIkRLVC0yIiwKICAgICAgInByb2plY3QiOiAiREtUIiwKICAgICAgInJhbmsiOiAzLAogICAgICAic3RhdHVzIjogImluYm94IiwKICAgICAgInBoYXNlIjogImluYm94IiwKICAgICAgIm5leHRfb3duZXIiOiAib3duZXIiLAogICAgICAiYmxvY2tlcnMiOiAwLAogICAgICAicHJvZ3Jlc3MiOiB7CiAgICAgICAgImRvbmUiOiAwLAogICAgICAgICJ0b3RhbCI6IDAKICAgICAgfSwKICAgICAgInByb21vdGVkX2luYm94IjogdHJ1ZSwKICAgICAgInJhbmtfcHJpbWl0aXZlIjogInByb21vdGVkX2luYm94IgogICAgfSwKICAgIHsKICAgICAgImlkIjogIkdGLTIiLAogICAgICAicHJvamVjdCI6ICJHRiIsCiAgICAgICJyYW5rIjogNCwKICAgICAgInN0YXR1cyI6ICJwbGFubmluZyIsCiAgICAgICJwaGFzZSI6ICJwbGFubmluZyIsCiAgICAgICJuZXh0X293bmVyIjogInByb2R1Y2VyIiwKICAgICAgImJsb2NrZXJzIjogMCwKICAgICAgInByb2dyZXNzIjogewogICAgICAgICJkb25lIjogMCwKICAgICAgICAidG90YWwiOiAyCiAgICAgIH0sCiAgICAgICJwYXVzZWQiOiB0cnVlLAogICAgICAicGF1c2VfcHJpbWl0aXZlIjogIm93bmVyX3N0YXR1c19waW4iCiAgICB9CiAgXSwKICAiY2FuZGlkYXRlcyI6IFsKICAgIHsKICAgICAgImlkIjogIkdGLTMiLAogICAgICAicHJvamVjdCI6ICJHRiIsCiAgICAgICJyYW5rIjogbnVsbCwKICAgICAgInN0YXR1cyI6ICJpbmJveCIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJES1QtMyIsCiAgICAgICJwcm9qZWN0IjogIkRLVCIsCiAgICAgICJyYW5rIjogbnVsbCwKICAgICAgInN0YXR1cyI6ICJpbmJveCIKICAgIH0KICBdLAogICJydWxlcyI6IFsKICAgIHsKICAgICAgImlkIjogIkExIiwKICAgICAgInNvdXJjZSI6ICJES1QtMzAyIGFjY2VwdGFuY2UgMSIsCiAgICAgICJ2YXJpYW50cyI6IFsKICAgICAgICAiZ2xvYmFsLXJlYWQiLAogICAgICAgICJmaWx0ZXJlZC1yZWFkIiwKICAgICAgICAiaW5kZXBlbmRlbnQtbGFuZXMiLAogICAgICAgICJ1bmtub3duLXJvdyIKICAgICAgXQogICAgfSwKICAgIHsKICAgICAgImlkIjogIkEyIiwKICAgICAgInNvdXJjZSI6ICJES1QtMzAyIGFjY2VwdGFuY2UgMiIsCiAgICAgICJ2YXJpYW50cyI6IFsKICAgICAgICAicG9pbnRlci1yZW9yZGVyIiwKICAgICAgICAicG9pbnRlci1wcm9tb3RlLXNsb3QiLAogICAgICAgICJwb2ludGVyLXByb21vdGUtYXBwZW5kIiwKICAgICAgICAidW5kby1wb2ludGVyIiwKICAgICAgICAiY29uZmxpY3QtcG9pbnRlciIKICAgICAgXQogICAgfSwKICAgIHsKICAgICAgImlkIjogIkEzIiwKICAgICAgInNvdXJjZSI6ICJES1QtMzAyIGFjY2VwdGFuY2UgMyIsCiAgICAgICJ2YXJpYW50cyI6IFsKICAgICAgICAia2V5Ym9hcmQtZWFybGllci1sYXRlciIsCiAgICAgICAgImtleWJvYXJkLWRlc3RpbmF0aW9uIiwKICAgICAgICAia2V5Ym9hcmQtcHJvbW90ZSIsCiAgICAgICAgImNvbmZsaWN0LWtleWJvYXJkIiwKICAgICAgICAiZW1wdHktbm9uZS1wYXVzZWQiCiAgICAgIF0KICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJBNCIsCiAgICAgICJzb3VyY2UiOiAiREtULTMwMiBhY2NlcHRhbmNlIDQiLAogICAgICAidmFyaWFudHMiOiBbCiAgICAgICAgImF4ZS10aGVtZXMiLAogICAgICAgICJuYXJyb3ctc3RhY2siLAogICAgICAgICJmaXQtMTQ0MCIsCiAgICAgICAgInNjYWxlLXJlbmRlciIsCiAgICAgICAgImJyb3dzZXItcmVwbGF5IgogICAgICBdCiAgICB9LAogICAgewogICAgICAiaWQiOiAiUDEiLAogICAgICAic291cmNlIjogIkRLVC0yOTIgcGxhbiBTMyBnbG9iYWwgcmFuayBhbmQgZmlsdGVyZWQgZ2xvYmFsIGFuY2hvciIsCiAgICAgICJ2YXJpYW50cyI6IFsKICAgICAgICAiZmlsdGVyZWQtcmVhZCIsCiAgICAgICAgImZpbHRlcmVkLW1vdmUtZ2xvYmFsLWFuY2hvciIKICAgICAgXQogICAgfSwKICAgIHsKICAgICAgImlkIjogIlAyIiwKICAgICAgInNvdXJjZSI6ICJES1QtMjkyIHBsYW4gUzMgb3duZXIgZ2VzdHVyZSwgcmV2aXNpb24sIG5vLW9wIGFuZCBVbmRvIiwKICAgICAgInZhcmlhbnRzIjogWwogICAgICAgICJvd25lci1vbmx5IiwKICAgICAgICAic3RhbGUtcmVmdXNhbCIsCiAgICAgICAgInNhbWUtcGxhY2Utbm9vcCIsCiAgICAgICAgInVuZG8tcG9pbnRlciIsCiAgICAgICAgImFscmVhZHktcmFua2VkLXJlZnVzYWwiCiAgICAgIF0KICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJQMyIsCiAgICAgICJzb3VyY2UiOiAiREtULTI5MiBwbGFuIFMzIGZvY3VzLCBsaXZlIGFubm91bmNlbWVudCBhbmQgZGlzYWJsZWQgY29udHJvbHMiLAogICAgICAidmFyaWFudHMiOiBbCiAgICAgICAgImZvY3VzLWxpdmUiLAogICAgICAgICJkaXNhYmxlZC1leHBsYW5hdGlvbiIsCiAgICAgICAgImtleWJvYXJkLWRlc3RpbmF0aW9uIgogICAgICBdCiAgICB9LAogICAgewogICAgICAiaWQiOiAiUDQiLAogICAgICAic291cmNlIjogIkRLVC0yOTIgcGxhbiBTMyBpbmRlcGVuZGVudCBwYWdpbmF0aW9uIGFuZCBmcmVzaG5lc3MiLAogICAgICAidmFyaWFudHMiOiBbCiAgICAgICAgImluZGVwZW5kZW50LWxhbmVzIiwKICAgICAgICAic3RhbGUtY3Vyc29yIiwKICAgICAgICAiZmlsdGVyLWN1cnNvciIKICAgICAgXQogICAgfSwKICAgIHsKICAgICAgImlkIjogIlA1IiwKICAgICAgInNvdXJjZSI6ICJES1QtMjkyIHBsYW4gUzMgZW1wdHksIG5vbmUgYW5kIHBhdXNlZCBzdGF0ZXMiLAogICAgICAidmFyaWFudHMiOiBbCiAgICAgICAgImVtcHR5LW5vbmUtcGF1c2VkIiwKICAgICAgICAiYWxsLWluZWxpZ2libGUiLAogICAgICAgICJhbHJlYWR5LXByb2R1Y2VkLW5vbmUiCiAgICAgIF0KICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJQNiIsCiAgICAgICJzb3VyY2UiOiAiREtULTI5MiBwbGFuIFMzIGFjY2Vzc2libGUgcmVzcG9uc2l2ZSBvd25lciBwYWdlIiwKICAgICAgInZhcmlhbnRzIjogWwogICAgICAgICJheGUtdGhlbWVzIiwKICAgICAgICAibmFycm93LXN0YWNrIiwKICAgICAgICAiZml0LTE0NDAiLAogICAgICAgICJicm93c2VyLXJlcGxheSIKICAgICAgXQogICAgfSwKICAgIHsKICAgICAgImlkIjogIlA3IiwKICAgICAgInNvdXJjZSI6ICJES1QtMjkyIHBsYW4gUzMgMjAvNTAwMC8xMDAwMDAgcGVyZm9ybWFuY2UiLAogICAgICAidmFyaWFudHMiOiBbCiAgICAgICAgInNjYWxlLXJlbmRlciIsCiAgICAgICAgInNjYWxlLXJhbmstMTAwMSIKICAgICAgXQogICAgfQogIF0sCiAgInZhcmlhbnRzIjogWwogICAgewogICAgICAiaWQiOiAiZ2xvYmFsLXJlYWQiLAogICAgICAic3RhdGUiOiAiYmFzZSIsCiAgICAgICJhY3Rpb24iOiAiT3BlbiAvcm9hZG1hcD9wcm9qZWN0PWFsbCIsCiAgICAgICJleHBlY3QiOiAiRm91ciByYW5rZWQgcm93cyBhdCBnbG9iYWwgcmFua3MgMS00LCB0d28gdW5yYW5rZWQgY2FuZGlkYXRlcywgc3RhdGUvYmxvY2tlci9wcm9ncmVzcy91bmtub3duIGZpZWxkcywgbmV4dCBzdWdnZXN0aW9uLiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJmaWx0ZXJlZC1yZWFkIiwKICAgICAgInN0YXRlIjogImJhc2UiLAogICAgICAiYWN0aW9uIjogIkZpbHRlciBES1QgdGhlbiBHRiIsCiAgICAgICJleHBlY3QiOiAiREtUIHNob3dzIHJhbmtzIDEgYW5kIDMsIEdGIHNob3dzIDIgYW5kIDQ7IGNhbmRpZGF0ZXMgZmlsdGVyIGluZGVwZW5kZW50bHk7IG5vIGxvY2FsIHJlbnVtYmVyLiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJpbmRlcGVuZGVudC1sYW5lcyIsCiAgICAgICJzdGF0ZSI6ICJUd28gcGFnZXMgaW4gZWFjaCBsYW5lLCBsaW1pdCAxIiwKICAgICAgImFjdGlvbiI6ICJQYWdlIHJhbmtlZCB0aGVuIGNhbmRpZGF0ZSwgYmFjayBhbmQgZm9yd2FyZCIsCiAgICAgICJleHBlY3QiOiAiRWFjaCBjdXJzb3IgYWZmZWN0cyBvbmx5IGl0cyBsYW5lOyBsYWJlbGxlZCBjb250cm9scyBwcmVzZXJ2ZSBmb2N1cyBhbmQgdG90YWxzLiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJ1bmtub3duLXJvdyIsCiAgICAgICJzdGF0ZSI6ICJXb3JrZmxvdyBzdGF0ZSB0ZW1wb3JhcmlseSB1bmF2YWlsYWJsZSBmb3Igb25lIGVwaWMiLAogICAgICAiYWN0aW9uIjogIk9wZW4gcGFnZSIsCiAgICAgICJleHBlY3QiOiAiRXhwbGljaXQgdW5rbm93biwgbm90IGludmVudGVkIHBoYXNlL2FjdGlvbjsgb3RoZXIgcm93cyByZW1haW4gdXNhYmxlLiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJwb2ludGVyLXJlb3JkZXIiLAogICAgICAic3RhdGUiOiAiYmFzZSIsCiAgICAgICJhY3Rpb24iOiAiRHJhZyBES1QtMSBoYW5kbGUgYWZ0ZXIgR0YtMSIsCiAgICAgICJleHBlY3QiOiAiT3duZXIgcmVvcmRlciByb3V0ZSByZWNlaXZlcyBleHBlY3RlZCByZXZpc2lvbiBhbmQgYWZ0ZXJfaWQgR0YtMTsgcmFuayBiZWNvbWVzIGdsb2JhbCAyOyBmb2N1cy9hbm5vdW5jZW1lbnQvVW5kby4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAicG9pbnRlci1wcm9tb3RlLXNsb3QiLAogICAgICAic3RhdGUiOiAiYmFzZSIsCiAgICAgICJhY3Rpb24iOiAiRHJhZyBHRi0zIGNhbmRpZGF0ZSBiZWZvcmUgREtULTIiLAogICAgICAiZXhwZWN0IjogIk93bmVyIHByb21vdGUgcm91dGUgd2l0aCBiZWZvcmVfaWQgREtULTI7IGNhbmRpZGF0ZSBzdGF5cyBJbmJveCwgZ2FpbnMgZ2xvYmFsIHJhbmsgMzsgVW5kbyBvZmZlcmVkLiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJwb2ludGVyLXByb21vdGUtYXBwZW5kIiwKICAgICAgInN0YXRlIjogImJhc2UiLAogICAgICAiYWN0aW9uIjogIkRyYWcgREtULTMgdG8gYXBwZW5kIHNsb3QiLAogICAgICAiZXhwZWN0IjogIlByb21vdGUgYm9keSBoYXMgbm8gYW5jaG9yOyBES1QtMyBzdGF5cyBJbmJveCwgcmVjZWl2ZXMgZmluYWwgZ2xvYmFsIHJhbmsuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogInVuZG8tcG9pbnRlciIsCiAgICAgICJzdGF0ZSI6ICJBZnRlciBjb21taXR0ZWQgcmVvcmRlciBvciBwcm9tb3Rpb24iLAogICAgICAiYWN0aW9uIjogIkFjdGl2YXRlIFVuZG8gdG9hc3QiLAogICAgICAiZXhwZWN0IjogIk9yaWdpbmFsIGdsb2JhbCByYW5rL29yZGVyIGFuZCBjYW5kaWRhdGUgbWVtYmVyc2hpcCByZXN0b3JlZCwgZm9jdXMvYW5ub3VuY2VtZW50IHVwZGF0ZWQuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogImNvbmZsaWN0LXBvaW50ZXIiLAogICAgICAic3RhdGUiOiAiQW5vdGhlciBvd25lciBhZHZhbmNlcyByZXZpc2lvbiBiZWZvcmUgZHJvcCIsCiAgICAgICJhY3Rpb24iOiAiRHJvcCBwZW5kaW5nIGRyYWciLAogICAgICAiZXhwZWN0IjogIjQwOSByZWZyZXNoZXMgY3VycmVudCBvcmRlciwgcHJlc2VydmVzIGludGVuZGVkIHJvdyBhbmQgZm9jdXM7IGNsZWFyIHJldHJ5IHdvcmRpbmc7IG5vIHNlY29uZCB3cml0ZS4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAia2V5Ym9hcmQtZWFybGllci1sYXRlciIsCiAgICAgICJzdGF0ZSI6ICJiYXNlIiwKICAgICAgImFjdGlvbiI6ICJGb2N1cyBES1QtMiwgTW92ZSBlYXJsaWVyIHRoZW4gbGF0ZXIiLAogICAgICAiZXhwZWN0IjogIlNhbWUgb3duZXIgcmVvcmRlciBBUEk7IGdsb2JhbCBuZWlnaGJvciBhbmNob3IsIHBvbGl0ZSBnbG9iYWwgcG9zaXRpb24gYW5kIHJvdyBmb2N1czsgVW5kby4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAia2V5Ym9hcmQtZGVzdGluYXRpb24iLAogICAgICAic3RhdGUiOiAiYmFzZSB3aXRoIGhpZGRlbiBjcm9zcy1wcm9qZWN0IG5laWdoYm9ycyIsCiAgICAgICJhY3Rpb24iOiAiQ2hvb3NlIEdGLTEgYXMgZGVzdGluYXRpb24gZm9yIERLVC0xIHdoaWxlIGZpbHRlcmVkIERLVCIsCiAgICAgICJleHBlY3QiOiAiR2xvYmFsIGFuY2hvciwgbm90IHBhcnRpYWwgZmlsdGVyZWQgb3JkZXI7IGZvY3VzIHJldGFpbmVkIGFuZCBnbG9iYWwgcmFuayBhbm5vdW5jZWQuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogImtleWJvYXJkLXByb21vdGUiLAogICAgICAic3RhdGUiOiAiYmFzZSIsCiAgICAgICJhY3Rpb24iOiAiVXNlIEFkZCB0byByb2FkbWFwIGRlc3RpbmF0aW9uIHBpY2tlciBmb3IgR0YtMyIsCiAgICAgICJleHBlY3QiOiAiT3duZXIgcHJvbW90ZSByb3V0ZSwgc2VsZWN0ZWQgZ2xvYmFsIHNsb3QsIGZvY3VzIGFuZCBVbmRvOyBubyBwb2ludGVyIHJlcXVpcmVkLiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJjb25mbGljdC1rZXlib2FyZCIsCiAgICAgICJzdGF0ZSI6ICJTdGFsZSByZXZpc2lvbiBhdCBrZXlib2FyZCBzdWJtaXQiLAogICAgICAiYWN0aW9uIjogIlN1Ym1pdCBkZXN0aW5hdGlvbiIsCiAgICAgICJleHBlY3QiOiAiUmVmcmVzaCB3aXRoIGV4cGxpY2l0IG9yZGVyLWNoYW5nZWQgbWVzc2FnZSwgcHJlc2VydmUgc2VsZWN0aW9uL2ZvY3VzOyByZXRyeSBmcm9tIGN1cnJlbnQgcmV2aXNpb24uIgogICAgfSwKICAgIHsKICAgICAgImlkIjogImVtcHR5LW5vbmUtcGF1c2VkIiwKICAgICAgInN0YXRlIjogIk5vIHJhbmtlZCByb3dzLCBubyBJbmJveCBjYW5kaWRhdGVzLCBubyBlbGlnaWJsZSBzdWdnZXN0aW9uOyBzZXBhcmF0ZWx5IHBhdXNlIEdGIHByb2plY3QiLAogICAgICAiYWN0aW9uIjogIk9wZW4gZWFjaCBzdGF0ZSIsCiAgICAgICJleHBlY3QiOiAiTm8gY29tbWl0dGVkIGVwaWNzIHlldDsgTm8gSW5ib3ggZXBpY3MgdG8gYWRkOyBObyBjb21taXR0ZWQgZXBpYyBuZWVkcyBhIHByb2R1Y2VyOyBwYXVzZWQgc3RhdGVkIGluIHdvcmRzLiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJhbGwtaW5lbGlnaWJsZSIsCiAgICAgICJzdGF0ZSI6ICJSYW5rZWQgZXBpY3MgYWxsIGFscmVhZHkgcHJvZHVjZWQsIGJsb2NrZWQsIG93bmVyIHdhaXRpbmcgb3IgcGF1c2VkIiwKICAgICAgImFjdGlvbiI6ICJPcGVuIHBhZ2UiLAogICAgICAiZXhwZWN0IjogIkV4cGxpY2l0IG5vbmUgc3VnZ2VzdGlvbjsgcm93IGZhY3RzIGRpc3Rpbmd1aXNoIHJlYXNvbnM7IG5vIHJlZCBvd25lci1hY3Rpb24gYmFkZ2UuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogImZpbHRlcmVkLW1vdmUtZ2xvYmFsLWFuY2hvciIsCiAgICAgICJzdGF0ZSI6ICJES1QgcmFua3MgMSBhbmQgMywgR0YgcmFuayAyIGhpZGRlbiBieSBES1QgZmlsdGVyIiwKICAgICAgImFjdGlvbiI6ICJNb3ZlIERLVCByYW5rIDMgYmVmb3JlIERLVCByYW5rIDEiLAogICAgICAiZXhwZWN0IjogIlJlcXVlc3QgbmFtZXMgZ2xvYmFsIGFuY2hvciBES1QtMTsgc2VydmVyIHJldHVybnMgY29udGlndW91cyBnbG9iYWwgb3JkZXIgYW5kIFVJIGFubm91bmNlcyByZXN1bHRpbmcgZ2xvYmFsIHJhbmsuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogIm93bmVyLW9ubHkiLAogICAgICAic3RhdGUiOiAiQWdlbnQgYmVhcmVyLCBNQ1AgYW5kIGZvcmVpZ24gT3JpZ2luIGF0dGVtcHRzIiwKICAgICAgImFjdGlvbiI6ICJUcnkgZ2VzdHVyZSBvdXRzaWRlIG93bmVyIGJyb3dzZXIgdGhlbiBvd25lciBicm93c2VyIiwKICAgICAgImV4cGVjdCI6ICJSZWZ1c2FscyBjaGFuZ2Ugbm90aGluZzsgYXV0aG9yaXplZCBvd25lciBicm93c2VyIHN1Y2NlZWRzIHdpdGggQ1NSRi9PcmlnaW4gcHJvdGVjdGlvbnMuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogInN0YWxlLXJlZnVzYWwiLAogICAgICAic3RhdGUiOiAiU3RhbGUgZXhwZWN0ZWRfcmV2aXNpb24iLAogICAgICAiYWN0aW9uIjogIlJlb3JkZXIvcHJvbW90ZSIsCiAgICAgICJleHBlY3QiOiAiNDA5IGFuZCBjdXJyZW50IG9yZGVyOyBubyB3cml0ZSB1bnRpbCBleHBsaWNpdCByZXRyeS4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAic2FtZS1wbGFjZS1ub29wIiwKICAgICAgInN0YXRlIjogIlJhbmtlZCByb3cgYWxyZWFkeSBhdCBjaG9zZW4gcG9zaXRpb24iLAogICAgICAiYWN0aW9uIjogIk1vdmUgdG8gc2FtZSBwbGFjZSIsCiAgICAgICJleHBlY3QiOiAidW5jaGFuZ2VkIHRydWUgYW5kIHNhbWUgcmV2aXNpb247IG5vIFVuZG8gb2ZmZXJlZC4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAiYWxyZWFkeS1yYW5rZWQtcmVmdXNhbCIsCiAgICAgICJzdGF0ZSI6ICJDYW5kaWRhdGUgcmVjZWl2ZWQgYSByYW5rIGluIGFub3RoZXIgcmVxdWVzdCIsCiAgICAgICJhY3Rpb24iOiAiUHJvbW90ZSBmcm9tIHN0YWxlIGNhbmRpZGF0ZSBsaXN0IiwKICAgICAgImV4cGVjdCI6ICJWYWxpZGF0aW9uL2NvbmZsaWN0IHJlZnVzYWwsIHJlZnJlc2g7IG5vIGR1cGxpY2F0ZSByYW5rIG9yIFVuZG8uIgogICAgfSwKICAgIHsKICAgICAgImlkIjogImZvY3VzLWxpdmUiLAogICAgICAic3RhdGUiOiAiU3VjY2Vzc2Z1bCBwb2ludGVyIGFuZCBrZXlib2FyZCBtb3ZlcyIsCiAgICAgICJhY3Rpb24iOiAiTW92ZSBlYWNoIHJvdyIsCiAgICAgICJleHBlY3QiOiAiUG9saXRlIGxpdmUgcmVnaW9uIGFubm91bmNlcyBJRCBhbmQgZ2xvYmFsIHBvc2l0aW9uOyBmb2N1cyByZW1haW5zIG9uIG1vdmVkIHJvdyBhZnRlciBET00gcmVmcmVzaC4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAiZGlzYWJsZWQtZXhwbGFuYXRpb24iLAogICAgICAic3RhdGUiOiAiRmlyc3QvbGFzdCByYW5rZWQgcm93LCBubyBjYW5kaWRhdGUsIHBhdXNlZCBwcm9qZWN0IiwKICAgICAgImFjdGlvbiI6ICJJbnNwZWN0IG1vdmUgY29udHJvbHMiLAogICAgICAiZXhwZWN0IjogIkRpc2FibGVkIGNvbnRyb2xzIGhhdmUgcHJvZ3JhbW1hdGljIGV4cGxhbmF0aW9uLCBuZXZlciBjb2xvciBvbmx5LiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJzdGFsZS1jdXJzb3IiLAogICAgICAic3RhdGUiOiAiUm9hZG1hcCByZXZpc2lvbiBjaGFuZ2VzIGJldHdlZW4gcGFnZXMiLAogICAgICAiYWN0aW9uIjogIlVzZSBvbGQgcmFua2VkL2NhbmRpZGF0ZSBjdXJzb3IiLAogICAgICAiZXhwZWN0IjogIkV4cGxpY2l0IGNvbmZsaWN0L3JlZmV0Y2gsIG5vIHNraXBwZWQgb3IgZHVwbGljYXRlZCByb3cuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogImZpbHRlci1jdXJzb3IiLAogICAgICAic3RhdGUiOiAiQ3Vyc29yIGlzc3VlZCBmb3IgYWxsIHByb2plY3RzIiwKICAgICAgImFjdGlvbiI6ICJBcHBseSB1bmRlciBES1QgZmlsdGVyIiwKICAgICAgImV4cGVjdCI6ICJFeHBsaWNpdCBzY29wZSBtaXNtYXRjaC9yZWZldGNoOyBubyBzaWxlbnQgc2tpcC4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAiYXhlLXRoZW1lcyIsCiAgICAgICJzdGF0ZSI6ICJCYXNlIGFuZCBlbXB0eS9jb25mbGljdCBzY3JlZW5zIiwKICAgICAgImFjdGlvbiI6ICJSdW4gYXhlIFdDQUcgMi4xIEFBIGluIGxpZ2h0IGFuZCBkYXJrIiwKICAgICAgImV4cGVjdCI6ICJObyBzZXJpb3VzL2NyaXRpY2FsIHZpb2xhdGlvbnM7IG5hbWVkIGRyYWcgaGFuZGxlcywga2V5Ym9hcmQgYnV0dG9ucywgc3RhdHVzL2ZvY3VzIGN1ZXMuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogIm5hcnJvdy1zdGFjayIsCiAgICAgICJzdGF0ZSI6ICJCYXNlIGF0IHdpZHRoIDcwMCBhbmQgMzc1IiwKICAgICAgImFjdGlvbiI6ICJPcGVuIGFuZCBtb3ZlIHdpdGgga2V5Ym9hcmQiLAogICAgICAiZXhwZWN0IjogIk1ldGFkYXRhIHN0YWNrcywgY29udHJvbHMga2VlcCBuYW1lcywgbm8gc2lkZXdheXMgc3BpbGwgb3IgZHJhZy1vbmx5IGFjdGlvbi4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAiZml0LTE0NDAiLAogICAgICAic3RhdGUiOiAiMjAgcHJvamVjdHMgYW5kIHBvcHVsYXRlZCBwYWdlIGF0IDE0NDB4OTAwIiwKICAgICAgImFjdGlvbiI6ICJPcGVuIC9yb2FkbWFwIiwKICAgICAgImV4cGVjdCI6ICJQYWdlIGNvbnRlbnQgYW5kIGFjdGl2ZSBjb250cm9scyBmaXQ7IHNjcmVlbnNob3QsIG92ZXJmbG93IHJlcG9ydCBhbmQgYm90aCB0aGVtZXMgYXR0YWNoZWQuIgogICAgfSwKICAgIHsKICAgICAgImlkIjogInNjYWxlLXJlbmRlciIsCiAgICAgICJzdGF0ZSI6ICIyMCBwcm9qZWN0cywgNTAwMCBpdGVtcywgMTAwMDAwIGV2ZW50cyIsCiAgICAgICJhY3Rpb24iOiAiQ29sZCBsb2FkIGFuZCBpbi1hcHAgL3JvYWRtYXAgc3dpdGNoIiwKICAgICAgImV4cGVjdCI6ICJFYWNoIGZpcnN0IG1lYW5pbmdmdWwgcmVuZGVyIHVuZGVyIDEgc2Vjb25kLCBzZXBhcmF0ZWx5IG1lYXN1cmVkIHdpdGggZml4dHVyZSBhbmQgcXVlcnkgc2FtcGxlcy4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAic2NhbGUtcmFuay0xMDAxIiwKICAgICAgInN0YXRlIjogIjEwMDErIGdsb2JhbGx5IHJhbmtlZCBlcGljcyB3aXRoIG1peGVkIHByb2plY3RzIiwKICAgICAgImFjdGlvbiI6ICJQYWdlIHRvIGxhdGVyIHJvd3MsIHJlb3JkZXIgcmFuayAxMDAxLCBVbmRvIiwKICAgICAgImV4cGVjdCI6ICJObyBzY2hlbWEgdHJ1bmNhdGlvbiwgZ2xvYmFsIHJhbmsgYW5ub3VuY2VtZW50IGFuZCBVbmRvIHJlbWFpbiBjb3JyZWN0LiIKICAgIH0sCiAgICB7CiAgICAgICJpZCI6ICJicm93c2VyLXJlcGxheSIsCiAgICAgICJzdGF0ZSI6ICJTYW1lIHByb3RlY3RlZCBmaXh0dXJlIGZvciBldmVyeSBhcm0iLAogICAgICAiYWN0aW9uIjogIlBvaW50ZXIgcmVvcmRlci9wcm9tb3RlLCBrZXlib2FyZCByZW9yZGVyL3Byb21vdGUsIGZpbHRlciwgY29uZmxpY3QsIFVuZG8iLAogICAgICAiZXhwZWN0IjogIklkZW50aWNhbCBwcmUtbWVyZ2UgYnJvd3NlciBqb3VybmV5IGFuZCBheGUgZXZpZGVuY2UgZm9yIGJsaW5kIHJldmlldy4iCiAgICB9LAogICAgewogICAgICAiaWQiOiAiYWxyZWFkeS1wcm9kdWNlZC1ub25lIiwKICAgICAgInN0YXRlIjogIkVhcmxpZXN0IHJhbmtlZCBQbGFubmluZyBlcGljIGhhcyByZWNvcmRlZCBwcm9kdWNlciBhbmQgYW5vdGhlciBoYXMgdGlja2V0LXJ1bi1vbmx5IHByb2R1Y2VyIiwKICAgICAgImFjdGlvbiI6ICJPcGVuIHBhZ2UgYW5kIE5leHQgdG8gc3RhcnQgYWR2aXNvcnkiLAogICAgICAiZXhwZWN0IjogIk5laXRoZXIgYWxyZWFkeS1wcm9kdWNlZCBlcGljIGlzIHN1Z2dlc3RlZDsgcm93IHByb2R1Y2VyIHN0YXRlcyBhcmUgZXhwbGljaXQgYW5kIHRoZSBuZXh0IGVsaWdpYmxlIG9yIG5vbmUgaXMgc2hvd24uIgogICAgfQogIF0KfVxu',
  'base64',
);
const frozen = JSON.parse(frozenBytes.toString('utf8').replace(/\\n$/, '')) as {
  ranked: {
    id: string;
    project: string;
    rank: number;
    status: string;
    phase: string;
    next_owner: string;
    blockers: number;
    progress: { done: number; total: number };
    paused?: boolean;
    promoted_inbox?: boolean;
  }[];
  candidates: { id: string; project: string; status: string; rank: null }[];
  variants: { id: string }[];
};

test('frozen S3 fixture identity and all 31 variant IDs', () => {
  expect(createHash('sha256').update(frozenBytes).digest('hex')).toBe(
    'f8ad1e69d75b45724c655d0fd9163f11f0b220126798fb40fe9f8e8f49bcbd3f',
  );
  expect(frozen.variants).toHaveLength(31);
});

useSeededContainer();

async function mockRoadmap(page: Page, extraRanked = 0) {
  let revision = 1;
  let ranked = frozen.ranked.map((item) => ({
    id: item.id,
    project: item.project,
    title: `Epic ${item.id}`,
    rank: item.rank,
    status: item.status,
    workflow_state: {
      phase: item.phase,
      substatus: item.phase,
      next_owner: item.next_owner,
      next_action: `${item.next_owner} next`,
    },
    blockers: {
      total: item.blockers,
      items: item.blockers
        ? [{ id: 'DKT-1', title: 'Epic DKT-1', status: 'planning', satisfied_when: 'done' }]
        : [],
    },
    progress: {
      done: item.progress.done,
      total: item.progress.total,
      active: 0,
      queued: item.progress.total - item.progress.done,
      blocked: 0,
    },
    producer: { state: 'none' },
    paused: !!item.paused,
    held: false,
    unknown: [],
  }));
  if (extraRanked) {
    const first = ranked[0]!;
    ranked = Array.from({ length: extraRanked }, (_, index) => ({
      ...first,
      id: `DKT-${index + 100}`,
      rank: index + 1,
      title: `Scale epic ${index + 1}`,
    }));
  }
  let candidates = frozen.candidates.map((item) => ({ ...item, title: `Epic ${item.id}` }));
  const writes: { route: string; body: Record<string, unknown> }[] = [];
  let staleNext = false;
  const initial = { ranked: structuredClone(ranked), candidates: structuredClone(candidates) };

  await page.route(/\/api\/bootstrap(?:\?.*)?$/, async (route) => {
    const original = await route.fetch();
    const boot = await original.json();
    const template = boot.projects?.[0] ?? {
      color: '#336699',
      default_satisfied_when: 'done',
      version: 1,
      created_by: null,
    };
    await route.fulfill({
      response: original,
      json: {
        ...boot,
        projects: ['DKT', 'GF'].map((key) => ({
          ...template,
          key,
          name: key,
          short_name: key,
          paused: false,
        })),
      },
    });
  });
  await page.route(/\/api\/roadmap(?:\/|\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/roadmap') {
      const project = url.searchParams.get('project') ?? 'all';
      const limit = Number(url.searchParams.get('limit') ?? 20);
      const candidateLimit = Number(url.searchParams.get('candidate_limit') ?? 20);
      const rstart = Number(url.searchParams.get('cursor') ?? 0);
      const cstart = Number(url.searchParams.get('candidate_cursor') ?? 0);
      const r = ranked.filter((item) => project === 'all' || item.project === project);
      const c = candidates.filter((item) => project === 'all' || item.project === project);
      await route.fulfill({
        json: {
          revision,
          project,
          ranked: {
            total: r.length,
            rows: r.slice(rstart, rstart + limit),
            next_cursor: rstart + limit < r.length ? String(rstart + limit) : null,
          },
          candidates: {
            total: c.length,
            rows: c.slice(cstart, cstart + candidateLimit),
            next_cursor:
              cstart + candidateLimit < c.length ? String(cstart + candidateLimit) : null,
          },
          next_to_start: r[0] ? { id: r[0].id, rank: r[0].rank, reason: 'needs a producer' } : null,
        },
      });
      return;
    }
    const body = route.request().postDataJSON() as Record<string, unknown>;
    writes.push({ route: url.pathname, body });
    if (staleNext) {
      staleNext = false;
      revision++;
      await route.fulfill({
        status: 409,
        json: {
          error: {
            code: 'conflict',
            message: 'Order changed',
            current: { revision, order: ranked.map((item) => item.id) },
          },
        },
      });
      return;
    }
    const id = String(body.epic_id);
    const promote = url.pathname.endsWith('promote');
    const source = promote
      ? candidates.find((item) => item.id === id)
      : ranked.find((item) => item.id === id);
    if (!source) {
      await route.fulfill({
        status: 400,
        json: { error: { code: 'validation', message: 'Already ranked' } },
      });
      return;
    }
    const beforeOrder = ranked.map((item) => item.id).join(',');
    if (promote) candidates = candidates.filter((item) => item.id !== id);
    ranked = ranked.filter((item) => item.id !== id);
    const at = body.before_id
      ? ranked.findIndex((item) => item.id === body.before_id)
      : body.after_id
        ? ranked.findIndex((item) => item.id === body.after_id) + 1
        : ranked.length;
    ranked.splice(at, 0, {
      ...ranked[0]!,
      ...source,
      rank: 0,
      status: promote ? 'inbox' : source.status,
    });
    ranked = ranked.map((item, index) => ({ ...item, rank: index + 1 }));
    revision++;
    if (!promote && ranked.map((item) => item.id).join(',') === beforeOrder) {
      revision--;
      await route.fulfill({
        json: {
          unchanged: true,
          epic_id: id,
          rank: at + 1,
          revision,
          order: ranked.map((item) => item.id),
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        mutation_id: `mut_${revision}`,
        epic_id: id,
        rank: at + 1,
        revision,
        order: ranked.map((item) => item.id),
      },
    });
  });
  await page.route(/\/api\/mutations\/[^/]+\/undo$/, async (route) => {
    ranked = structuredClone(initial.ranked);
    candidates = structuredClone(initial.candidates);
    revision++;
    await route.fulfill({ json: { mutation_id: `mut_${revision}`, undone: true } });
  });
  return {
    writes,
    stale: () => {
      staleNext = true;
    },
    order: () => ranked.map((row) => row.id),
  };
}

test.describe('frozen Roadmap owner journeys', () => {
  test.beforeEach(async ({ page }) => {
    await unlock(page.context());
    await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
    await page.context().addInitScript(() => localStorage.setItem('docket.theme', 'light'));
  });

  test('global and filtered reads keep true rank and separate lanes', async ({ page }) => {
    await mockRoadmap(page);
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    await expect(page.locator('[data-roadmap-id="DKT-2"] .roadmap-rank')).toHaveText('3');
    await page.getByRole('combobox', { name: 'Roadmap project' }).selectOption('DKT');
    await expect(page.getByRole('heading', { name: 'Committed · 2' })).toBeVisible();
    await expect(page.locator('[data-roadmap-id="DKT-2"] .roadmap-rank')).toHaveText('3');
    await expect(page.locator('[data-roadmap-id="GF-1"]')).toHaveCount(0);
    await expect(page.locator('[data-roadmap-id="DKT-3"]')).toBeVisible();
  });

  test('ranked and candidate pages advance independently @protected', async ({ page }) => {
    await mockRoadmap(page);
    await page.goto('/roadmap?limit=1&candidate_limit=1');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    await expect(page.locator('[data-roadmap-id="DKT-1"]')).toBeVisible();
    await expect(page.locator('[data-roadmap-id="GF-3"]')).toBeVisible();
    await page.getByRole('button', { name: 'Next committed page' }).click();
    await expect(page.locator('[data-roadmap-id="GF-1"] .roadmap-rank')).toHaveText('2');
    await expect(page.locator('[data-roadmap-id="GF-3"]')).toBeVisible();
    await page.getByRole('button', { name: 'Next candidates page' }).click();
    await expect(page.locator('[data-roadmap-id="DKT-3"]')).toBeVisible();
    await expect(page.locator('[data-roadmap-id="GF-1"]')).toBeVisible();
    await page.getByRole('button', { name: 'Previous committed page' }).click();
    await expect(page.locator('[data-roadmap-id="DKT-1"]')).toBeVisible();
    await expect(page.locator('[data-roadmap-id="DKT-3"]')).toBeVisible();
  });

  test('keyboard earlier, destination, promote, conflict and Undo @protected', async ({ page }) => {
    const fixture = await mockRoadmap(page);
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    await page
      .locator('[data-roadmap-id="DKT-2"]')
      .getByRole('button', { name: 'Move earlier' })
      .click();
    await expect.poll(() => fixture.writes.length).toBe(1);
    expect(fixture.writes[0]?.body).toMatchObject({
      epic_id: 'DKT-2',
      expected_revision: 1,
      before_id: 'GF-1',
    });
    await expect(page.locator('[data-roadmap-status]')).toContainText('global position 2');
    await expect(page.locator('[data-roadmap-id="DKT-2"] [data-roadmap-focus]')).toBeFocused();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('[data-roadmap-id="DKT-2"] .roadmap-rank')).toHaveText('3');
    await page
      .locator('[data-roadmap-id="GF-3"]')
      .getByRole('button', { name: 'Add to roadmap', exact: true })
      .click();
    await page.getByRole('combobox', { name: 'Destination for GF-3' }).selectOption('DKT-2');
    await expect.poll(() => fixture.writes.length).toBe(2);
    expect(fixture.writes[1]?.body).toMatchObject({ epic_id: 'GF-3', before_id: 'DKT-2' });
    await expect(page.locator('[data-roadmap-id="GF-3"] [data-roadmap-focus]')).toBeFocused();
    fixture.stale();
    await page
      .locator('[data-roadmap-id="DKT-1"]')
      .getByRole('button', { name: 'Choose destination' })
      .click();
    await page.getByRole('combobox', { name: 'Destination for DKT-1' }).selectOption('GF-1');
    await expect(page.locator('[data-roadmap-status]')).toContainText('The order changed');
    expect(fixture.writes).toHaveLength(3);
  });

  test('real pointer reorder and promote use owner anchors @protected', async ({ page }) => {
    const fixture = await mockRoadmap(page);
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    // The fourth drop slot is immediately after GF-1 in the initial global order.
    await page
      .getByRole('button', { name: 'Drag DKT-1 to reorder' })
      .dragTo(page.locator('.roadmap-drop').nth(3));
    await expect.poll(() => fixture.writes.length).toBe(1);
    expect(fixture.writes[0]?.body).toMatchObject({ epic_id: 'DKT-1', after_id: 'GF-1' });
    await page
      .getByRole('button', { name: 'Drag GF-3 to add to roadmap' })
      .dragTo(page.locator('.roadmap-drop').nth(4));
    await expect.poll(() => fixture.writes.length).toBe(2);
    expect(fixture.writes[1]?.route).toBe('/api/roadmap/promote');
    expect(fixture.writes[1]?.body).toMatchObject({ epic_id: 'GF-3', before_id: 'DKT-2' });
  });

  test('keyboard later and a stale pointer drop keep one owner write each @protected', async ({
    page,
  }) => {
    const fixture = await mockRoadmap(page);
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    await page
      .locator('[data-roadmap-id="DKT-1"]')
      .getByRole('button', { name: 'Move later' })
      .click();
    await expect.poll(() => fixture.writes.length).toBe(1);
    expect(fixture.writes[0]?.body).toMatchObject({
      epic_id: 'DKT-1',
      expected_revision: 1,
      after_id: 'GF-1',
    });
    await expect(page.locator('[data-roadmap-id="DKT-1"] [data-roadmap-focus]')).toBeFocused();
    fixture.stale();
    await page
      .getByRole('button', { name: 'Drag GF-3 to add to roadmap' })
      .dragTo(
        page.locator('[data-roadmap-id="GF-2"]').locator('..').locator('.roadmap-drop').first(),
      );
    await expect.poll(() => fixture.writes.length).toBe(2);
    expect(fixture.writes[1]?.route).toBe('/api/roadmap/promote');
    await expect(page.locator('[data-roadmap-status]')).toContainText('The order changed');
    await expect(page.locator('[data-roadmap-id="GF-3"]')).toBeVisible();
  });

  test('dark theme pointer and keyboard moves preserve focus and announcement @protected', async ({
    page,
  }) => {
    await page.context().addInitScript(() => localStorage.setItem('docket.theme', 'dark'));
    const fixture = await mockRoadmap(page);
    await page.goto('/roadmap');
    await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    await page
      .getByRole('button', { name: 'Drag DKT-1 to reorder' })
      .dragTo(page.locator('.roadmap-drop').nth(3));
    await expect.poll(() => fixture.writes.length).toBe(1);
    expect(fixture.writes[0]?.body).toMatchObject({ epic_id: 'DKT-1', after_id: 'GF-1' });
    await page
      .locator('[data-roadmap-id="DKT-2"]')
      .getByRole('button', { name: 'Move earlier' })
      .click();
    await expect.poll(() => fixture.writes.length).toBe(2);
    expect(fixture.writes[1]?.body).toMatchObject({
      epic_id: 'DKT-2',
      expected_revision: 2,
      before_id: 'DKT-1',
    });
    await expect(page.locator('[data-roadmap-status]')).toContainText('global position 2');
    await expect(page.locator('[data-roadmap-id="DKT-2"] [data-roadmap-focus]')).toBeFocused();
    await expectAxeClean(page, 'Roadmap dark move', { themes: ['dark'] });
  });

  test('filtered destination names a hidden global neighbour; append and no-op stay distinct @protected', async ({
    page,
  }) => {
    const fixture = await mockRoadmap(page);
    await page.goto('/roadmap?project=DKT');
    await expect(page.getByRole('heading', { name: 'Committed · 2' })).toBeVisible();
    await page
      .locator('[data-roadmap-id="DKT-2"]')
      .getByRole('button', { name: 'Choose destination' })
      .click();
    await page.getByRole('combobox', { name: 'Destination for DKT-2' }).selectOption('GF-1');
    await expect.poll(() => fixture.writes.length).toBe(1);
    expect(fixture.writes[0]?.body).toMatchObject({ epic_id: 'DKT-2', before_id: 'GF-1' });
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    await page
      .getByRole('button', { name: 'Drag DKT-3 to add to roadmap' })
      .dragTo(page.locator('.roadmap-drop').last());
    await expect.poll(() => fixture.writes.length).toBe(2);
    expect(fixture.writes[1]?.body).toMatchObject({ epic_id: 'DKT-3' });
    expect(fixture.writes[1]?.body).not.toHaveProperty('before_id');
    expect(fixture.writes[1]?.body).not.toHaveProperty('after_id');
  });

  test('a same-place gesture offers no Undo @protected', async ({ page }) => {
    const fixture = await mockRoadmap(page);
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    await page
      .getByRole('button', { name: 'Drag DKT-1 to reorder' })
      .dragTo(page.locator('.roadmap-drop').nth(2));
    await expect.poll(() => fixture.writes.length).toBe(1);
    await expect(page.locator('[data-roadmap-status]')).toContainText(
      'already at global position 1',
    );
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  });

  test('rank 1001 remains addressable, announces global position and can be undone @protected', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const fixture = await mockRoadmap(page, 1001);
    await page.goto('/roadmap?limit=100');
    await expect(page.getByRole('heading', { name: 'Committed · 1001' })).toBeVisible();
    for (let index = 0; index < 10; index++)
      await page.getByRole('button', { name: 'Next committed page' }).click();
    await expect(page.locator('[data-roadmap-id="DKT-1100"] .roadmap-rank')).toHaveText('1001');
    await page
      .locator('[data-roadmap-id="DKT-1100"]')
      .getByRole('button', { name: 'Move earlier' })
      .click();
    await expect(page.locator('[data-roadmap-status]')).toContainText('global position 1000');
    await expect(page.locator('[data-roadmap-id="DKT-1100"] [data-roadmap-focus]')).toBeFocused();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => fixture.order().at(-1)).toBe('DKT-1100');
  });

  test('axe light and dark, narrow stacking and 1440x900 fit @protected', async ({ page }) => {
    await mockRoadmap(page);
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { name: 'Committed · 4' })).toBeVisible();
    for (const width of [1440, 700, 375]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((value) => {
          document.body.dataset.theme = value;
        }, theme);
        await expectAxeClean(page, `Roadmap ${width} ${theme}`, { themes: [theme] });
        const layout = await layoutReport(page);
        expect(layout.sideways, `Roadmap sideways at ${width} ${theme}`).toBe(0);
        expect(layout.overflow, `Roadmap spill at ${width} ${theme}`).toEqual([]);
        if (width === 1440)
          await test.info().attach(`roadmap-${theme}-1440x900.png`, {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
      }
    }
  });
});
