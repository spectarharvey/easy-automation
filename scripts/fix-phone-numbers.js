// Run this ONCE: node scripts/fix-phone-numbers.js
// It cleans @lid and @c.us from all WhatsAppContact phone numbers

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function fixPhoneNumbers() {
  console.log('🔍 Finding contacts with malformed phone numbers...');

  const allContacts = await prisma.whatsAppContact.findMany();
  
  let fixed = 0;
  let duplicates = 0;

  for (const contact of allContacts) {
    // Check if phone has @lid, @c.us, or any other suffix
    if (contact.phone.includes('@') || contact.phone.startsWith('+')) {
      // Clean the phone: remove @anything suffix and leading +
      const cleanPhone = contact.phone
        .replace(/@.*/g, '')   // remove @lid, @c.us etc
        .replace(/^\+/, '')    // remove leading +
        .replace(/\D/g, '');   // keep only digits

      console.log(`  Fixing: "${contact.phone}" → "${cleanPhone}"`);

      // Check if a clean version already exists for this tenant+channel
      const existing = await prisma.whatsAppContact.findFirst({
        where: {
          tenantId: contact.tenantId,
          phone: cleanPhone,
          channel: contact.channel,
          id: { not: contact.id }
        },
        include: { messages: true }
      });

      if (existing) {
        // Duplicate found — merge messages into the existing clean contact then delete this one
        console.log(`  ⚠️  Duplicate found (id=${existing.id}). Merging ${contact.messages?.length || 0} messages...`);
        
        await prisma.whatsAppMessage.updateMany({
          where: { contactId: contact.id },
          data: { contactId: existing.id }
        });

        await prisma.whatsAppContact.delete({ where: { id: contact.id } });
        duplicates++;
      } else {
        // No duplicate — just fix the phone number
        await prisma.whatsAppContact.update({
          where: { id: contact.id },
          data: { phone: cleanPhone }
        });
        fixed++;
      }
    }
  }

  console.log(`\n✅ Done! Fixed ${fixed} phone numbers, merged ${duplicates} duplicates.`);
  await prisma.$disconnect();
}

fixPhoneNumbers().catch(e => {
  console.error('❌ Error:', e);
  process.exit(1);
});