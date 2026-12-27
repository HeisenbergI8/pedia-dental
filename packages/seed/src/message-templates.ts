import { MessageKind, type MessageTemplate } from "@pedia/shared";

/** Default wording, each saying first what it is for. PRIMOLAR is a sender name, so parents call, never reply. For the clinic to edit on the Messages page. Instructions need the dentist's review (plan Q5). */
const DEFAULTS: Record<MessageKind, [name: string, body: string]> = {
  appointment_confirmation: ["Appointment confirmation", "Appointment booked: Hi {guardian_name}, {child_first_name}'s dental appointment at {clinic_name} is on {date} at {time} with {dentist_name}. Please call the clinic to change it."],
  appointment_reminder: ["Appointment reminder", "Appointment reminder: {child_first_name} has a dental appointment at {clinic_name} on {date} at {time} with {dentist_name}. Please arrive 10 minutes early."],
  post_extraction: ["Post-extraction instructions", "Care after {child_first_name}'s extraction: keep biting on the gauze for 30 minutes. No rinsing, spitting or straws today. Soft, cool food only. Call {clinic_name} if the bleeding doesn't stop."],
  post_pulpotomy: ["Post-pulpotomy instructions", "Care after pulpotomy: {child_first_name}'s tooth may feel sore for a day or two after today's pulpotomy. Give pain relief only as the dentist advised, and avoid hard or sticky food on that side."],
  fluoride_instructions: ["Fluoride instructions", "Care after fluoride: {child_first_name} had fluoride today. Please wait 30 minutes before eating or drinking, and don't brush until tonight."],
  pre_treatment: ["Pre-treatment instructions", "How to prepare for {child_first_name}'s visit on {date} at {time}: a light meal 2 hours before, brush teeth, and bring any medicines your child takes."],
  missed_appointment: ["Missed appointment", "Missed appointment: Hi {guardian_name}, we missed {child_first_name} at {clinic_name} on {date}. Please call us to book a new time."],
  follow_up_reminder: ["Follow-up reminder", "Follow-up reminder: Hi {guardian_name}, {child_first_name} is due for a follow-up check on {date}. Please call {clinic_name} to book."],
  recall: ["Recall or 6-month checkup", "Checkup reminder: Hi {guardian_name}, it's time for {child_first_name}'s dental checkup (due {date}). Please call {clinic_name} to book."],
  birthday: ["Birthday greeting", "Happy birthday, {child_first_name}! Everyone at {clinic_name} wishes you a bright, healthy smile."],
};

export const defaultMessageTemplates = (clinicId: string, at: string): MessageTemplate[] =>
  MessageKind.options.map((kind) => ({ clinicId, kind, name: DEFAULTS[kind][0], body: DEFAULTS[kind][1], updatedAt: at }));

// Composition is a shared rule now (B9 E14); re-exported so seed.ts and mocks/outbox.ts import it unchanged.
export { composeMessage, type MessageEvent, type MessageRefs } from "@pedia/shared";
