

export function ProjectAvatar({
  imageUrl,
  name,
  size = "sm",
}: {
  imageUrl?: string | null;
  name: string;
  size?: "sm" | "md";
}) {
  const dim = size === "md" ? "w-10 h-10 text-base" : "w-8 h-8 text-xs";
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={name}
        className={`${dim} object-contain border border-foreground/30 bg-card shrink-0`}
      />
    );
  }
  return (
    <div
      className={`${dim} border border-foreground text-foreground font-heading font-bold flex items-center justify-center shrink-0`}
    >
      {name.charAt(0).toUpperCase()}
    </div>
  );
}
