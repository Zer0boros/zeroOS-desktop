/** Pure body presentation calculations shared by Studio and Personal. No store or transport. */
export function calcBmi(kg: number | null, heightCm: number | null) {
  if (!kg || !heightCm || heightCm <= 0) return null;
  const m = heightCm / 100;
  return kg / (m * m);
}

export function kgForBmi(heightCm: number, bmi: number) {
  const m = heightCm / 100;
  return bmi * m * m;
}

export const BMI_SCALE = {
  min: 15,
  max: 40,
  bands: [
    { id: "uw", label: "Underweight", lo: 15, hi: 18.5, fill: "#6479a2" },
    { id: "hw", label: "Healthy weight", lo: 18.5, hi: 25, fill: "#3f8f75" },
    { id: "ow", label: "Overweight", lo: 25, hi: 30, fill: "#b58b45" },
    { id: "ob", label: "Obesity", lo: 30, hi: 40, fill: "#a7666b" },
  ],
} as const;

export function bmiBand(bmi: number) {
  if (bmi < 18.5) return "Underweight";
  if (bmi < 25) return "Healthy weight";
  if (bmi < 30) return "Overweight";
  if (bmi < 35) return "Obesity class I";
  if (bmi < 40) return "Obesity class II";
  return "Obesity class III";
}

export function bmiBandFill(bmi: number) {
  if (bmi < 18.5) return "#6479a2";
  if (bmi < 25) return "#3f8f75";
  if (bmi < 30) return "#b58b45";
  return "#a7666b";
}

export function bmiMarkerPct(bmi: number) {
  const { min, max } = BMI_SCALE;
  return Math.min(100, Math.max(0, ((bmi - min) / (max - min)) * 100));
}

export function formatDay(iso: string) {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
