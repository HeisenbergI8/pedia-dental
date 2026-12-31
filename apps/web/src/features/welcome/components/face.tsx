import { faceUrl, type PersonId } from "../content";

/** Decorative: the person's name is always written beside it. */
export function Face({ id, className }: { id: PersonId; className?: string }) {
  // A small local SVG: next/image adds nothing here.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={faceUrl(id)} alt="" width={200} height={200} className={className} />;
}
